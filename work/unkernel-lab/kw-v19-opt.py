# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v19 ARM64 JIT optimizations inspired by head-to-head benchmarking
against TinyARM v1.6.0 (Apache-2.0) and layered cleanly on top of kw-v18-opt:

1. Inline Short Forward `if`-Skip Folding (KW_V19_SHORT_IF=1):
   - When a side-exit (bcond_x / cbz_x / tbz_x) jumps forward 1..8 ops to a target
     PC that is already decoded later in the SAME block, and the skipped body ops
     are pure straight-line non-flag-writing ops (ALU/bits/mem/inline FP-SIMD),
     fold it into a structured inline Wasm `if (taken) { l_jl += skip } else { body }`
     instead of exiting the block / bouncing through `br_table` + `checkedEntry`.
   - 100% fault-, instret-, and CNTVCT-exact (lowers max_jl to (1<<54)-1 so jl+skip
     can never overflow bit 63).

2. Module-Cached `l_fp_st` + Zero-GPR Scalar FP-in-`v128` + Vector Output-Range
   Fast Path (KW_V19_FP_FAST=1):
   - Caches `l_fp_st = fpcr_clean | (ixc_set << 1)` ONCE in the module prologue
     (only when `use.uses_fp` is true; refreshed immediately on MSR FPCR/FPSR,
     generic(), fpSlow/vecFpSlow, and `|= 2` on orIxcIf/orIxcV).
   - Eliminates per-op FPCR/FPSR memory loads and fzOk checks across scalar FP
     (`FADD`/`FSUB`/`FMUL`/`FNMUL`/`FDIV`/`FSQRT`/`FMADD`..`FNMSUB`/`FCMP`) and
     AdvSIMD vector FP (`FADD`/`FSUB`/`FMUL`/`FDIV`/`FABD`/`FADDP`/`FMLA`/`FMLS`/`FSQRT`).
   - Keeps scalar FP inputs/outputs in `v128` (`f64x2/f32x4.extract_lane 0`,
     `replace_lane 0`, direct `relaxed_[n]madd` without extract+splat, typed `select`
     on `v128` for `FCSEL`), preserving 100% bit-exact IEEE-754 + ARM64 FPSR.

3. Self-Loop Invariant D-TLB Base Hoisting + Non-Consecutive Intra-Block D-TLB
   Coalescing (KW_V19_MEM_HOIST=1):
   - Hoists up to 3 loop-invariant fixed-offset base pointers `(rn, is_write)` out
     of tight self-loops (`<= 32` ops) via a single pre-loop D-TLB range probe
     (including `code_flag == 0` for writes), turning every in-loop load/store on
     those bases into a single raw Wasm load/store with constant memarg offset.
   - Upgrades `KW_V11_SP_BATCH` from strictly consecutive memory ops to a bitmask
     batch that coalesces same-base same-direction accesses across intervening
     pure ALU/bits/FP/SIMD ops and independent loads (100% fault- and SMC-exact).

4. Direct Forward Structured `br` + Unpolled Non-Back-Edge `checkedEntry` +
   In-Region Cross-Page Leaf-Call (`BL`..`RET X30`) Inlining (KW_V19_REGION_FLOW=1):
   - In `emitMembersOf` (`v1` and `v2`), forward intra-region transitions
     (`target_pos > cur_pos`) emit a direct structured Wasm `br` straight to the
     target's open `checkedEntry` block instead of bouncing through `loop -> br_table`.
   - Skips redundant `*irqp`/`code_epoch` `I.poll(e)` on strictly-forward non-header
     region members (preserving `<= 48`-insn poll spacing for exact SMP coherence).
   - Inlines compact pure leaf callee members (`<= 16` ops ending in `RET X30`
     without modifying `X30`) directly at `BL` call sites inside `emitMember`,
     eliminating `br_table` hops and `RET` PC-comparison chains across pages.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v18-opt.py', str(target)], check=True)

OPT_SHORT_IF = os.environ.get('KW_V19_SHORT_IF', '1') == '1'
OPT_FP_FAST = os.environ.get('KW_V19_FP_FAST', '1') == '1'
OPT_MEM_HOIST = os.environ.get('KW_V19_MEM_HOIST', '1') == '1'
OPT_REGION_FLOW = os.environ.get('KW_V19_REGION_FLOW', '1') == '1'
OPT_POLL_CACHE = os.environ.get('KW_V19_POLL_CACHE', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# Shared local slots in common.zig: reserve l_hoist0..2, l_hoist_ok, l_fp_st,
# l_ep_ptr, l_seen_ep (n_mem: 10 -> 17) + f32x4/f64x2 lane opcodes + loadFpState()
# ---------------------------------------------------------------------------
if OPT_FP_FAST or OPT_MEM_HOIST or OPT_POLL_CACHE:
    edit('src/a64/jit/common.zig', [
        ('''pub const l_mem: u32 = 33;
pub const n_mem = 10;
const l_xbase: u32 = 43;
const l_tpidr: u32 = 75;
pub const l_vtmp: u32 = 76;
pub const l_u: u32 = 77;''',
         '''pub const l_mem: u32 = 33;
pub const n_mem = 17;
pub const l_hoist0: u32 = 43;
pub const l_hoist_ok: u32 = 46;
pub const l_fp_st: u32 = 47;
pub const l_ep_ptr: u32 = 48;
pub const l_seen_ep: u32 = 49;
const l_xbase: u32 = 50;
const l_tpidr: u32 = 82;
pub const l_vtmp: u32 = 83;
pub const l_u: u32 = 84;'''),
        ('''    pub const i64x2_extract_lane = 0x1d;
    pub const i64x2_replace_lane = 0x1e;''',
         '''    pub const i64x2_extract_lane = 0x1d;
    pub const i64x2_replace_lane = 0x1e;
    pub const f32x4_extract_lane = 0x1f;
    pub const f32x4_replace_lane = 0x20;
    pub const f64x2_extract_lane = 0x21;
    pub const f64x2_replace_lane = 0x22;'''),
    ])

    # Add cm.loadFpState(e) & cm.markFpIxc(e) right before `pub const S = struct`
    edit('src/a64/jit/common.zig', [
        ('''/// Wasm SIMD opcodes (after the 0xfd prefix; `Emit.vop`, `Emit.vlane`).
pub const S = struct {''',
         '''/// Load cached FP fast-state into `l_fp_st`:
/// bit 0 = FPCR clean (RMode == RN && FZ == 0), bit 1 = FPSR.IXC set.
pub fn loadFpState(e: *Emit) void {
    const c_ = @import("../common.zig");
    const fpcr_off: u64 = @as(u64, ops.nzcv_slot) * 8 + 4;
    const fpcr_clean_mask: u64 = @as(u64, (@as(u32, 3) << c_.FPCR_RMODE_SHIFT) | c_.FPCR_FZ);
    const ixc_bit: u64 = @as(u64, c_.FPSR_IXC) << 32;
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i64_load, 2, fpcr_off);
    e.tee(l_t + 7);
    e.k64(fpcr_clean_mask);
    e.op(W.i64_and);
    e.op(W.i64_eqz); // 1 if RMode == RN and FZ == 0
    e.get(l_t + 7);
    e.k64(ixc_bit);
    e.op(W.i64_and);
    e.op(W.i64_eqz);
    e.op(W.i32_eqz); // 1 if IXC set
    e.k32(1);
    e.op(W.i32_shl);
    e.op(W.i32_or);
    e.op(W.i64_ext_u);
    e.set(l_fp_st);
}

/// Set cached FPSR.IXC bit (bit 1) in `l_fp_st` after storing FPSR_IXC.
pub fn markFpIxc(e: *Emit) void {
    e.get(l_fp_st);
    e.k64(2);
    e.op(W.i64_or);
    e.set(l_fp_st);
}

/// Wasm SIMD opcodes (after the 0xfd prefix; `Emit.vop`, `Emit.vlane`).
pub const S = struct {'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 1: Inline Short Forward `if`-Skip Folding (KW_V19_SHORT_IF=1)
# ---------------------------------------------------------------------------
if OPT_SHORT_IF:
    # Lower max_jl to (1 << 54) - 1 so l_jl + skip can never overflow bit 63
    edit('src/emu/jitcore.zig', [
        ('''pub const max_jl: u64 = (1 << 55) - 1;''',
         '''pub const max_jl: u64 = (1 << 54) - 1;'''),
    ])

    # Export branch.taken so emit.zig can emit inline short-if conditions
    edit('src/a64/jit/branch.zig', [
        ('''fn taken(e: *Emit, o: Op) void {''',
         '''pub fn taken(e: *Emit, o: Op) void {'''),
    ])

    # Add skip_end / in_skip_if / skip_limit to EmitExt + planShortIf + emitShortIf in emit.zig
    edit('src/a64/jit/emit.zig', [
        ('''    stale: bool = false,
    member: []const Op = &.{},
    scalar_end: usize = 0,
    alu: alu.Ext = .{},''',
         '''    stale: bool = false,
    member: []const Op = &.{},
    scalar_end: usize = 0,
    skip_end: [64]u8 = @splat(0),
    in_skip_if: bool = false,
    skip_limit: usize = 0,
    alu: alu.Ext = .{},'''),
        ('''pub fn beginMember(e: *Emit, o: []const Op) void {
    e.x.member = o;
    e.x.scalar_end = 0;
    e.x.stale = false; // a member is entered with its locals current
    vec.beginMember(e);
    alu.beginMember(e, o);
    bits.beginMember(e, o);
    mem.beginMember(e, o);
    branch.beginMember(e, o);
}''',
         '''fn isPureSkipBodyOp(e: *Emit, o: Op) bool {
    return switch (family(o.h)) {
        .alu => switch (o.h) {
            .adds_i, .ands_i, .addsubs_r, .adds_rr, .ands_r, .ccmp => false,
            .adc => o.g & 2 == 0,
            else => true,
        },
        .bits, .mem => true,
        .branch => false,
        .none => blk: {
            const raw = o.aux();
            if (gen.decode(raw)) |f| {
                if (!gen.enabled(e, f)) break :blk false;
                break :blk switch (f.kind) {
                    .to_x, .from_x, .ins64, .movi, .logic, .dup, .mrs_fp, .mrs_nzcv, .mrs_k, .fmov1, .fimm, .fcsel, .farith, .fsqrt, .fmadd, .fminmax, .cvtf, .cvtz, .cvta, .cvtr, .fcvt, .fcvt16, .farith16, .frint, .pauth_nop, .xpac => true,
                    else => false,
                };
            }
            if (atomic.decode(raw) != null) break :blk false;
            if (xzrLoad(o) != null) break :blk true;
            if (vec.decode(raw)) |v| {
                if (!vec.enabled(e, v)) break :blk false;
                break :blk true;
            }
            if (crc.decode(raw)) |x| break :blk crc.enabled(e, x);
            break :blk false;
        },
    };
}

/// Plan non-overlapping inline short forward `if`-skips inside `o[0..o.len]`.
pub fn planShortIf(e: *Emit, o: []const Op, start_pc: u64) void {
    e.x.skip_end = @splat(0);
    e.x.in_skip_if = false;
    e.x.skip_limit = 0;
    const n = @min(o.len, 64);
    if (n < 3) return;
    var pcs: [64]u64 = undefined;
    var pc = start_pc;
    for (0..n) |i| {
        pcs[i] = pc;
        pc = O.nextPc(o[i], pc);
    }
    var k: usize = 0;
    while (k + 2 < n) {
        const op = o[k];
        if (op.h == .bcond_x or op.h == .cbz_x or op.h == .tbz_x) {
            const max_j = @min(n, k + 10);
            var found: usize = 0;
            var j: usize = k + 2;
            while (j < max_j) : (j += 1) {
                // Stop before a synthetic trailing goto (not a real guest instruction).
                if (o[j].h == .goto) break;
                if (pcs[j] == op.imm) {
                    found = j;
                    break;
                }
            }
            if (found != 0) {
                var ok = true;
                for (k + 1 .. found) |m| {
                    if (!isPureSkipBodyOp(e, o[m])) {
                        ok = false;
                        break;
                    }
                }
                if (ok) {
                    e.x.skip_end[k] = @intCast(found);
                    k = found;
                    continue;
                }
            }
        }
        k += 1;
    }
}

/// Emit a folded short forward `if`-skip at op `k` targeting op `j` (`k+1..j-1` skipped).
pub fn emitShortIf(e: *Emit, o: []const Op, k: usize, j: usize, pc_k: u64, b: *const Block, self_loop: bool) u64 {
    vec.flush(e);
    e.x.mem.batch_active = false;
    if (e.x.stale) {
        reloadAt(e, k, self_loop);
        e.x.stale = false;
    }
    const skip_n: u64 = @intCast(j - k - 1);
    branch.taken(e, o[k]);
    e.open(W.@"if", W.void_t);
    e.get(jc.l_jl);
    e.k64(skip_n);
    e.op(W.i64_add);
    e.set(jc.l_jl);
    e.op(W.@"else");
    const saved_r = e.x.mem.r_valid;
    const saved_w = e.x.mem.w_valid;
    const saved_sr = e.x.mem.sp_r_valid;
    const saved_sw = e.x.mem.sp_w_valid;
    const saved_in = e.x.in_skip_if;
    const saved_lim = e.x.skip_limit;
    const saved_se = e.x.scalar_end;
    e.x.in_skip_if = true;
    e.x.skip_limit = j;
    var mpc = O.nextPc(o[k], pc_k);
    for (k + 1 .. j) |m| {
        emitOp(e, o[m], m, mpc, b, self_loop);
        mpc = O.nextPc(o[m], mpc);
    }
    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.in_skip_if = saved_in;
    e.x.skip_limit = saved_lim;
    e.x.scalar_end = saved_se;
    e.x.mem.r_valid = saved_r;
    e.x.mem.w_valid = saved_w;
    e.x.mem.sp_r_valid = saved_sr;
    e.x.mem.sp_w_valid = saved_sw;
    e.close();
    return mpc;
}

pub fn beginMember(e: *Emit, o: []const Op) void {
    e.x.member = o;
    e.x.scalar_end = 0;
    e.x.skip_end = @splat(0);
    e.x.in_skip_if = false;
    e.x.skip_limit = 0;
    e.x.stale = false; // a member is entered with its locals current
    vec.beginMember(e);
    alu.beginMember(e, o);
    bits.beginMember(e, o);
    mem.beginMember(e, o);
    branch.beginMember(e, o);
}'''),
    ])

    # Guard emitRangeRun so it never runs past skip_limit inside a short-if body
    edit('src/a64/jit/generic.zig', [
        ('''    for (e.x.member[at.k..]) |o| {
        if (count == run.len or o.h != .generic) break;''',
         '''    const end_lim = if (e.x.in_skip_if) e.x.skip_limit else e.x.member.len;
    for (e.x.member[at.k..end_lim]) |o| {
        if (count == run.len or o.h != .generic) break;'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 2: Cached `l_fp_st` + Zero-GPR Scalar FP-in-v128 + Vector Output-Range
# ---------------------------------------------------------------------------
if OPT_FP_FAST:
    # 2a. emit.zig: add `uses_fp` to Use + init l_fp_st in prologue/prologueWithSkip/reloadAt
    edit('src/a64/jit/emit.zig', [
        ('''    /// Bits 0..3 (IA/IB/DA/DB): PAuth keys whose disabled fast path this module assumes.
    pauth_mask: u8 = 0,

    pub fn add(u: *Use, x: Use) void {
        u.read |= x.read;
        u.write |= x.write;
        u.vread |= x.vread;
        u.vwrite |= x.vwrite;
        u.tpidr_read = u.tpidr_read or x.tpidr_read;
        u.tpidr_write = u.tpidr_write or x.tpidr_write;
        u.flags_read = u.flags_read or x.flags_read;
        u.flags_write = u.flags_write or x.flags_write;
        u.pauth_mask |= x.pauth_mask;
    }''',
         '''    /// Bits 0..3 (IA/IB/DA/DB): PAuth keys whose disabled fast path this module assumes.
    pauth_mask: u8 = 0,
    /// True if any op reads/writes FP arithmetic or FCMP (loads cached `l_fp_st` once).
    uses_fp: bool = false,

    pub fn add(u: *Use, x: Use) void {
        u.read |= x.read;
        u.write |= x.write;
        u.vread |= x.vread;
        u.vwrite |= x.vwrite;
        u.tpidr_read = u.tpidr_read or x.tpidr_read;
        u.tpidr_write = u.tpidr_write or x.tpidr_write;
        u.flags_read = u.flags_read or x.flags_read;
        u.flags_write = u.flags_write or x.flags_write;
        u.pauth_mask |= x.pauth_mask;
        u.uses_fp = u.uses_fp or x.uses_fp;
    }'''),
        ('''    if (live_f) load(e, W.i64_load32_u, 2, O.nzcv_slot, cm.l_nzcv);
    mem.initModule(e);
}''',
         '''    if (live_f) load(e, W.i64_load32_u, 2, O.nzcv_slot, cm.l_nzcv);
    if (u.uses_fp) cm.loadFpState(e);
    mem.initModule(e);
}'''),
        ('''    // regs.nzcv is the low half of its slot (fpcr the high half).
    if ((use.flags_read or use.flags_write) and !skip.flags_write) load(e, W.i64_load32_u, 2, O.nzcv_slot, cm.l_nzcv);
    mem.initModule(e);
}''',
         '''    // regs.nzcv is the low half of its slot (fpcr the high half).
    if ((use.flags_read or use.flags_write) and !skip.flags_write) load(e, W.i64_load32_u, 2, O.nzcv_slot, cm.l_nzcv);
    if (use.uses_fp) cm.loadFpState(e);
    mem.initModule(e);
}'''),
    ])

    # 2b. generic.zig: set uses_fp, fast fp(), fast fcmp/fcsel, fast farith/fsqrt/fmaFused via l_fp_st
    edit('src/a64/jit/generic.zig', [
        ('''        .fccmp => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(.{ .flags_read = true, .flags_write = true }),
        .fcmp => cm.rd(vlo(f.n)).with(if (f.zero) .{} else cm.rd(vlo(f.m))).with(.{ .flags_write = true }),
        .fjcvtzs => cm.rd(vlo(f.n)).with(cm.wr(xs(f.d))).with(.{ .flags_write = true }),
        .farith, .farith16, .fminmax => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.wr(vlo(f.d))),
        .fmadd => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.rd(vlo(f.a))).with(cm.wr(vlo(f.d))),
        .fsqrt, .fmov1, .fcvt, .fcvt16, .frint => cm.rd(vlo(f.n)).with(cm.wr(vlo(f.d))),
        .fimm => cm.wr(vlo(f.d)),
        .fcsel => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.wr(vlo(f.d))).with(.{ .flags_read = true }),
        .cvtf => cm.rd(if (f.vr) vlo(f.n) else xs(f.n)).with(cm.wr(vlo(f.d))),
        .cvtz, .cvta, .cvtr => cm.rd(vlo(f.n)).with(cm.wr(if (f.vr) vlo(f.d) else xs(f.d))),
        .svc => .{},
        .msr_nzcv => cm.rd(xs(f.n)).with(.{ .flags_write = true }),
        .msr_fp => cm.rd(xs(f.n)),''',
         '''        .fccmp => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(.{ .flags_read = true, .flags_write = true, .uses_fp = true }),
        .fcmp => cm.rd(vlo(f.n)).with(if (f.zero) .{} else cm.rd(vlo(f.m))).with(.{ .flags_write = true, .uses_fp = true }),
        .fjcvtzs => cm.rd(vlo(f.n)).with(cm.wr(xs(f.d))).with(.{ .flags_write = true, .uses_fp = true }),
        .farith, .farith16, .fminmax => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.wr(vlo(f.d))).with(.{ .uses_fp = true }),
        .fmadd => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.rd(vlo(f.a))).with(cm.wr(vlo(f.d))).with(.{ .uses_fp = true }),
        .fsqrt, .fcvt, .fcvt16, .frint => cm.rd(vlo(f.n)).with(cm.wr(vlo(f.d))).with(.{ .uses_fp = true }),
        .fmov1 => cm.rd(vlo(f.n)).with(cm.wr(vlo(f.d))),
        .fimm => cm.wr(vlo(f.d)),
        .fcsel => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.wr(vlo(f.d))).with(.{ .flags_read = true }),
        .cvtf => cm.rd(if (f.vr) vlo(f.n) else xs(f.n)).with(cm.wr(vlo(f.d))).with(.{ .uses_fp = true }),
        .cvtz, .cvta, .cvtr => cm.rd(vlo(f.n)).with(cm.wr(if (f.vr) vlo(f.d) else xs(f.d))).with(.{ .uses_fp = true }),
        .svc => .{},
        .msr_nzcv => cm.rd(xs(f.n)).with(.{ .flags_write = true }),
        .msr_fp => cm.rd(xs(f.n)).with(.{ .uses_fp = true }),'''),
        # Zero-GPR FP extract in fp() when SIMD is enabled
        ('''fn fp(e: *Emit, r: u8, double: bool) void {
    cm.get(e, vlo(r));
    if (double) e.op(0xbf) else { // f64.reinterpret_i64
        e.op(W.i32_wrap);
        e.op(0xbe); // f32.reinterpret_i32
    }
}''',
         '''fn fp(e: *Emit, r: u8, double: bool) void {
    if (e.simd) {
        cm.getV(e, r);
        e.vlane(if (double) cm.S.f64x2_extract_lane else cm.S.f32x4_extract_lane, 0);
        return;
    }
    cm.get(e, vlo(r));
    if (double) e.op(0xbf) else { // f64.reinterpret_i64
        e.op(W.i32_wrap);
        e.op(0xbe); // f32.reinterpret_i32
    }
}

fn k128Gen(e: *Emit, lo: u64, hi: u64) void {
    e.vop(0x0c);
    var b: [16]u8 = undefined;
    std.mem.writeInt(u64, b[0..8], lo, .little);
    std.mem.writeInt(u64, b[8..16], hi, .little);
    e.ops(&b);
}'''),
        # Refresh l_fp_st on MSR FPCR/FPSR
        ('''            e.mem(W.i64_store32, 2, fpcr_off + 4 * @as(u64, f.h));
        },''',
         '''            e.mem(W.i64_store32, 2, fpcr_off + 4 * @as(u64, f.h));
            if (e.use != null and e.use.?.uses_fp) cm.loadFpState(e);
        },'''),
        # Fast FCMP/FCCMP: check cached l_fp_st bit 0 (zero memory load!) and NaN via FP eq
        ('''            isNan(e, f.n, dbl);
            if (!f.zero) {
                isNan(e, f.m, dbl);
                e.op(W.i32_or);
            }
            fzOk(e, if (f.zero) &.{f.n} else &.{ f.n, f.m }, dbl, null, .registers);
            e.op(W.i32_eqz);
            e.op(W.i32_or);''',
         '''            if (e.simd) {
                fp(e, f.n, dbl);
                fp(e, f.n, dbl);
                e.op(if (dbl) W.f64_ne else Fo.f32_ne);
                if (!f.zero) {
                    fp(e, f.m, dbl);
                    fp(e, f.m, dbl);
                    e.op(if (dbl) W.f64_ne else Fo.f32_ne);
                    e.op(W.i32_or);
                }
            } else {
                isNan(e, f.n, dbl);
                if (!f.zero) {
                    isNan(e, f.m, dbl);
                    e.op(W.i32_or);
                }
            }
            if (e.use != null and e.use.?.uses_fp) {
                e.get(cm.l_fp_st);
                e.k64(1);
                e.op(W.i64_and);
                e.op(W.i64_eqz);
                e.op(W.i32_or);
            } else {
                fzOk(e, if (f.zero) &.{f.n} else &.{ f.n, f.m }, dbl, null, .registers);
                e.op(W.i32_eqz);
                e.op(W.i32_or);
            }'''),
        # Fast FCSEL in v128 domain (typed select v128 + lane mask, zero GPR crossing!)
        ('''        .fcsel => {
            const m: u64 = if (f.h == 1) ~@as(u64, 0) else if (f.h == 2) 0xffff else 0xffff_ffff;
            cm.get(e, vlo(f.n));
            andMask(e, m);
            cm.get(e, vlo(f.m));
            andMask(e, m);
            alu.cond(e, @intCast(f.k));
            e.op(W.select);
            cm.setScalar(e, vlo(f.d));
        },''',
         '''        .fcsel => {
            const m: u64 = if (f.h == 1) ~@as(u64, 0) else if (f.h == 2) 0xffff else 0xffff_ffff;
            if (e.simd) {
                cm.getV(e, f.n);
                cm.getV(e, f.m);
                alu.cond(e, @intCast(f.k));
                e.ops(&.{ 0x1c, 0x01, 0x7b }); // typed select v128
                k128Gen(e, m, 0);
                e.vop(0x4e); // v128.and (zeros inactive upper lanes)
                cm.setV(e, f.d);
            } else {
                cm.get(e, vlo(f.n));
                andMask(e, m);
                cm.get(e, vlo(f.m));
                andMask(e, m);
                alu.cond(e, @intCast(f.k));
                e.op(W.select);
                cm.setScalar(e, vlo(f.d));
            }
        },'''),
        # Refresh l_fp_st after fpSlow and markFpIxc in orIxcIf
        ('''    e.callTable(@intFromPtr(&opexec.jitFp));
    e.op(W.drop);
    if ((f.kind != .cvtz and f.kind != .cvta and f.kind != .cvtr and f.kind != .fjcvtzs) or f.vr) return cm.loadV(e, f.d);''',
         '''    e.callTable(@intFromPtr(&opexec.jitFp));
    e.op(W.drop);
    if (e.use != null and e.use.?.uses_fp) cm.loadFpState(e);
    if ((f.kind != .cvtz and f.kind != .cvta and f.kind != .cvtr and f.kind != .fjcvtzs) or f.vr) return cm.loadV(e, f.d);'''),
        ('''    e.mem(W.i32_store, 2, fpsr_off);
    e.close();
}

/// FPSR |= the flags''',
         '''    e.mem(W.i32_store, 2, fpsr_off);
    if (e.use != null and e.use.?.uses_fp) cm.markFpIxc(e);
    e.close();
}

/// FPSR |= the flags'''),
        # Fast scalar farith/fsqrt in v128 domain using cached l_fp_st (0 memory loads, 0 GPR transfers on inputs/output!)
        ('''fn fpFast(e: *Emit, f: Fast, at: At) void {
    if (f.kind == .cvtz or f.kind == .cvta or f.kind == .cvtr) return fpToInt(e, f, at);
    if (f.kind == .fmadd and e.simd and jc.fma_ok) return fmaFused(e, f, at);
    const dbl = f.h == 1;
    const t0 = cm.l_t;''',
         '''fn fpFast(e: *Emit, f: Fast, at: At) void {
    if (f.kind == .cvtz or f.kind == .cvta or f.kind == .cvtr) return fpToInt(e, f, at);
    if (f.kind == .fmadd and e.simd and jc.fma_ok) return fmaFused(e, f, at);
    const dbl = f.h == 1;
    const t0 = cm.l_t;
    if (e.simd and e.use != null and e.use.?.uses_fp and (f.kind == .farith or f.kind == .fsqrt)) {
        const lq = cm.l_q;
        k128Gen(e, 0, 0);
        fp(e, f.n, dbl);
        if (f.kind == .farith) {
            fp(e, f.m, dbl);
            fop(e, dbl, switch (f.op) {
                0 => Fo.f64_mul,
                1 => Fo.f64_div,
                2 => Fo.f64_add,
                else => Fo.f64_sub,
            }, switch (f.op) {
                0 => Fo.f32_mul,
                1 => Fo.f32_div,
                2 => Fo.f32_add,
                else => Fo.f32_sub,
            });
            if (f.neg) fop(e, dbl, Fo.f64_neg, Fo.f32_neg);
        } else {
            fop(e, dbl, Fo.f64_sqrt, Fo.f32_sqrt);
        }
        e.vlane(if (dbl) cm.S.f64x2_replace_lane else cm.S.f32x4_replace_lane, 0);
        e.tee(lq);
        if (dbl) e.vlane(cm.S.i64x2_extract_lane, 0) else {
            e.vlane(cm.S.i32x4_extract_lane, 0);
            e.op(W.i64_ext_u);
        }
        e.set(t0);
        inRange(e, t0, dbl);
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        e.get(lq);
        cm.setV(e, f.d);
        e.op(W.@"else");
        // Cold fallback: preserve exact IXC==0 / zero / FZ / NaN handling
        fpFastColdScalar(e, f, at);
        e.close();
        return;
    }
    fpFastColdScalar(e, f, at);
}

fn fpFastColdScalar(e: *Emit, f: Fast, at: At) void {
    const dbl = f.h == 1;
    const t0 = cm.l_t;'''),
        # Fast scalar fmaFused: NO extract_lane + splat on inputs, NO memory loads on hot path!
        ('''fn fmaFused(e: *Emit, f: Fast, at: At) void {
    const dbl = f.h == 1;
    const t0 = cm.l_t;
    const t1 = cm.l_t + 1;
    const t7 = cm.l_t + 7;
    const neg_a = (f.op & 2) != 0;
    const neg_p = ((f.op >> 1) ^ (f.op & 1)) != 0;
    for ([_]u8{ f.n, f.m, f.a }) |r| {
        cm.getV(e, r);
        if (dbl) {
            e.vlane(cm.S.i64x2_extract_lane, 0);
            e.vop(cm.S.i64x2_splat);
        } else {
            e.vlane(cm.S.i32x4_extract_lane, 0);
            e.vop(cm.S.i32x4_splat);
        }
    }
    if (neg_a) e.vop(if (dbl) cm.S.f64x2_neg else cm.S.f32x4_neg);
    e.vop(if (dbl)
        (if (neg_p) cm.S.f64x2_relaxed_nmadd else cm.S.f64x2_relaxed_madd)
    else if (neg_p) cm.S.f32x4_relaxed_nmadd else cm.S.f32x4_relaxed_madd);
    if (dbl) e.vlane(cm.S.i64x2_extract_lane, 0) else {
        e.vlane(cm.S.i32x4_extract_lane, 0);
        e.op(W.i64_ext_u);
    }
    e.set(t0);
    inRange(e, t0, dbl);
    fastIxc(e, t7);
    e.op(W.i32_and);
    fzOk(e, &.{ f.n, f.m, f.a }, dbl, t7, .registers);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(t0);
    cm.setScalar(e, vlo(f.d));
    e.op(W.@"else");''',
         '''fn fmaFused(e: *Emit, f: Fast, at: At) void {
    const dbl = f.h == 1;
    const t0 = cm.l_t;
    const t1 = cm.l_t + 1;
    const t7 = cm.l_t + 7;
    const lq = cm.l_q;
    const neg_a = (f.op & 2) != 0;
    const neg_p = ((f.op >> 1) ^ (f.op & 1)) != 0;
    // Direct lane-0 relaxed FMA in v128 domain: zero extract+splat round-trips!
    cm.getV(e, f.n);
    cm.getV(e, f.m);
    cm.getV(e, f.a);
    if (neg_a) e.vop(if (dbl) cm.S.f64x2_neg else cm.S.f32x4_neg);
    e.vop(if (dbl)
        (if (neg_p) cm.S.f64x2_relaxed_nmadd else cm.S.f64x2_relaxed_madd)
    else if (neg_p) cm.S.f32x4_relaxed_nmadd else cm.S.f32x4_relaxed_madd);
    e.tee(lq);
    if (dbl) e.vlane(cm.S.i64x2_extract_lane, 0) else {
        e.vlane(cm.S.i32x4_extract_lane, 0);
        e.op(W.i64_ext_u);
    }
    e.set(t0);
    inRange(e, t0, dbl);
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.op(W.i32_and);
    } else {
        fastIxc(e, t7);
        e.op(W.i32_and);
        fzOk(e, &.{ f.n, f.m, f.a }, dbl, t7, .registers);
        e.op(W.i32_and);
    }
    e.open(W.@"if", W.void_t);
    e.get(lq);
    k128Gen(e, if (dbl) ~@as(u64, 0) else 0xffff_ffff, 0);
    e.vop(0x4e); // v128.and (zero upper lanes in SIMD domain)
    cm.setV(e, f.d);
    e.op(W.@"else");
    if (e.use != null and e.use.?.uses_fp) {
        // Populate t7 = fpcr | (fpsr << 32) for cold IXC==0 / zero checks
        e.get(jc.l_x);
        e.addr();
        e.mem(W.i64_load, 2, fpcr_off);
        e.set(t7);
    }'''),
    ])

    # 2c. vec.zig: set uses_fp + cached l_fp_st ultra-fast output-range path on emitFpBin, emitFpMlaFused, emitFpSqrt + refresh on vecFpSlow/orIxcV
    edit('src/a64/jit/vec.zig', [
        ('''        .bin, .shlreg, .cmtst, .cmhu64, .pair, .pmull, .fp_bin, .fp_bin16, .fp_addp, .fp_minmax, .fp_cmp => nm.with(vw(v.d)),
        .un, .fp16_un, .cmz, .shift, .shll, .across, .paird, .aesmc, .aesimc, .sha1h, .fp_sqrt, .fp_cmp0, .fp_cvtf, .fp_cvtz => vr(v.n).with(vw(v.d)),
        .sra, .ins_shift, .narrow, .aese, .aesd, .sha256su0, .sha1su1, .sha512su0 => vr(v.n).with(vr(v.d)).with(vw(v.d)),
        .bsl, .long, .mla, .fp_mla, .fp_mla16, .sha1c, .sha1p, .sha1m, .sha1su0, .sha256h, .sha256h2, .sha256su1, .sha512h, .sha512h2, .sha512su1 => nm.with(vr(v.d)).with(vw(v.d)),''',
         '''        .bin, .shlreg, .cmtst, .cmhu64, .pair, .pmull => nm.with(vw(v.d)),
        .fp_bin, .fp_bin16, .fp_addp, .fp_minmax, .fp_cmp => nm.with(vw(v.d)).with(.{ .uses_fp = true }),
        .un, .fp16_un, .cmz, .shift, .shll, .across, .paird, .aesmc, .aesimc, .sha1h => vr(v.n).with(vw(v.d)),
        .fp_sqrt, .fp_cmp0, .fp_cvtf, .fp_cvtz => vr(v.n).with(vw(v.d)).with(.{ .uses_fp = true }),
        .sra, .ins_shift, .narrow, .aese, .aesd, .sha256su0, .sha1su1, .sha512su0 => vr(v.n).with(vr(v.d)).with(vw(v.d)),
        .bsl, .long, .mla, .sha1c, .sha1p, .sha1m, .sha1su0, .sha256h, .sha256h2, .sha256su1, .sha512h, .sha512h2, .sha512su1 => nm.with(vr(v.d)).with(vw(v.d)),
        .fp_mla, .fp_mla16 => nm.with(vr(v.d)).with(vw(v.d)).with(.{ .uses_fp = true }),'''),
        ('''    e.callTable(@intFromPtr(&opexec.jitFp));
    e.op(W.drop);
    cm.loadV(e, v.d);
}''',
         '''    e.callTable(@intFromPtr(&opexec.jitFp));
    e.op(W.drop);
    if (e.use != null and e.use.?.uses_fp) cm.loadFpState(e);
    cm.loadV(e, v.d);
}'''),
        ('''    e.mem(W.i32_store, 2, fpsr_off);
    e.close();
}

/// Push the v128 mask "bit `b` of FPCR.RMode is set"''',
         '''    e.mem(W.i32_store, 2, fpsr_off);
    if (e.use != null and e.use.?.uses_fp) cm.markFpIxc(e);
    e.close();
}

/// Push the v128 mask "bit `b` of FPCR.RMode is set"'''),
        # emitFpBin: 1-check cached l_fp_st==3 && inRangeMask(r).all_true hot path!
        ('''    e.get(a_loc);
    e.get(b_loc);
    vop(e, v.code);
    e.set(r_loc);
    inRangeMask(e, r_loc, dbl);
    isZeroMask(e, r_loc, dbl);''',
         '''    e.get(a_loc);
    e.get(b_loc);
    vop(e, v.code);
    e.set(r_loc);
    if (e.use != null and e.use.?.uses_fp) {
        inRangeMask(e, r_loc, dbl);
        e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        if (v.x == 4) e.vop(if (dbl) cm.S.f64x2_abs else cm.S.f32x4_abs);
        setFpRes(e, v);
        e.op(W.@"else");
    }
    inRangeMask(e, r_loc, dbl);
    isZeroMask(e, r_loc, dbl);'''),
        ('''    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}

fn emitFpSqrt(e: *Emit, v: V, at: At) void {''',
         '''    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
    if (e.use != null and e.use.?.uses_fp) e.close();
}

fn emitFpSqrt(e: *Emit, v: V, at: At) void {'''),
        # emitFpSqrt: 1-check cached l_fp_st==3 && inRangeMask(r).all_true hot path!
        ('''    vop(e, v.code);
    e.set(r_loc);
    inRangeMask(e, r_loc, dbl);
    isZeroMask(e, r_loc, dbl);
    e.vop(v128_or);''',
         '''    vop(e, v.code);
    e.set(r_loc);
    if (e.use != null and e.use.?.uses_fp) {
        inRangeMask(e, r_loc, dbl);
        e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        cm.setVq(e, v.d, v.q);
        e.op(W.@"else");
    }
    inRangeMask(e, r_loc, dbl);
    isZeroMask(e, r_loc, dbl);
    e.vop(v128_or);'''),
        ('''    } else {
        vecFpSlow(e, v, at);
    }
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}

fn emitFpMinmax(e: *Emit, v: V, at: At) void {''',
         '''    } else {
        vecFpSlow(e, v, at);
    }
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
    if (e.use != null and e.use.?.uses_fp) e.close();
}

fn emitFpMinmax(e: *Emit, v: V, at: At) void {'''),
        # emitFpMlaFused: 1-check cached l_fp_st==3 && inRangeMask(r).all_true hot path!
        ('''    e.vop(if (dbl)
        (if (v.x == 1) cm.S.f64x2_relaxed_nmadd else cm.S.f64x2_relaxed_madd)
    else if (v.x == 1) cm.S.f32x4_relaxed_nmadd else cm.S.f32x4_relaxed_madd);
    e.set(r_loc);
    inRangeMask(e, r_loc, dbl);
    isZeroMask(e, r_loc, dbl);
    isZeroMask(e, d_loc, dbl);''',
         '''    e.vop(if (dbl)
        (if (v.x == 1) cm.S.f64x2_relaxed_nmadd else cm.S.f64x2_relaxed_madd)
    else if (v.x == 1) cm.S.f32x4_relaxed_nmadd else cm.S.f32x4_relaxed_madd);
    e.set(r_loc);
    if (e.use != null and e.use.?.uses_fp) {
        inRangeMask(e, r_loc, dbl);
        e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        setFpRes(e, v);
        e.op(W.@"else");
    }
    inRangeMask(e, r_loc, dbl);
    isZeroMask(e, r_loc, dbl);
    isZeroMask(e, d_loc, dbl);'''),
        ('''        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
    }
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}

/// Push the v128 i64x2 mask "double lane of local l has a biased exponent''',
         '''        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
    }
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
    if (e.use != null and e.use.?.uses_fp) e.close();
}

/// Push the v128 i64x2 mask "double lane of local l has a biased exponent'''),
        # Shift-free inRangeMask for f32x4 (3 ops, 0 shifts!) and f64x2 (0 shifts!)
        ('''fn inRangeMask(e: *Emit, l: u32, dbl: bool) void {
    if (dbl) {
        e.get(l);
        e.k32(1);
        e.vop(cm.S.i64x2_shl);
        e.k32(53);
        e.vop(cm.S.i64x2_shr_u);
        e.set(lq + 5);
        e.get(lq + 5);
        k64x2(e, 1);
        e.vop(cm.S.i64x2_gt_s);
        e.get(lq + 5);
        k64x2(e, 2046);
        e.vop(cm.S.i64x2_lt_s);
        e.vop(v128_and);
    } else {
        e.get(l);
        e.k32(1);
        e.vop(cm.S.i32x4_shl);
        e.k32(24);
        e.vop(cm.S.i32x4_shr_u);
        k32x4(e, 2);
        e.vop(cm.S.i32x4_sub);
        k32x4(e, 252);
        e.vop(cm.S.i32x4_lt_u);
    }
}''',
         '''fn inRangeMask(e: *Emit, l: u32, dbl: bool) void {
    if (dbl) {
        e.get(l);
        k64x2(e, 0x7fff_ffff_ffff_ffff);
        e.vop(v128_and);
        e.tee(lq + 5);
        k64x2(e, 0x001f_ffff_ffff_ffff);
        e.vop(cm.S.i64x2_gt_s);
        e.get(lq + 5);
        k64x2(e, 0x7fe0_0000_0000_0000);
        e.vop(cm.S.i64x2_lt_s);
        e.vop(v128_and);
    } else {
        e.get(l);
        k32x4(e, 0x7fff_ffff);
        e.vop(v128_and);
        k32x4(e, 0x0100_0000);
        e.vop(cm.S.i32x4_sub);
        k32x4(e, 0x7e00_0000);
        e.vop(cm.S.i32x4_lt_u);
    }
}'''),
        # emitFpRun: allow FMUL (v.x == 2) with factor check, guard in_skip_if, use cached l_fp_st == 3!
        ('''fn canGroup(v: V) bool {
    return v.q and v.size == 2 and !v.bc and switch (v.k) {
        .fp_bin => v.x < 2,
        .fp_addp => true,
        .fp_mla => jc.fma_ok,
        else => false,
    };
}''',
         '''fn canGroup(v: V) bool {
    return v.q and v.size == 2 and !v.bc and switch (v.k) {
        .fp_bin => v.x <= 2,
        .fp_addp => true,
        .fp_mla => jc.fma_ok,
        else => false,
    };
}'''),
        ('''    for (e.x.member[at.k..]) |o| {
        if (count == run.len or o.h != .generic) break;
        const v = if (count == 0) first else decode(@truncate(o.aux())) orelse break;
        if (!canGroup(v)) break;
        const factors = (@as(u32, 1) << @intCast(v.n)) | (@as(u32, 1) << @intCast(v.m));
        const dest = @as(u32, 1) << @intCast(v.d);
        if (v.k == .fp_mla and writes & factors != 0) break;''',
         '''    const end_lim = if (comptime @hasField(@TypeOf(e.x), "in_skip_if"))
        (if (e.x.in_skip_if) e.x.skip_limit else e.x.member.len)
    else
        e.x.member.len;
    for (e.x.member[at.k..end_lim]) |o| {
        if (count == run.len or o.h != .generic) break;
        const v = if (count == 0) first else decode(@truncate(o.aux())) orelse break;
        if (!canGroup(v)) break;
        const factors = (@as(u32, 1) << @intCast(v.n)) | (@as(u32, 1) << @intCast(v.m));
        const dest = @as(u32, 1) << @intCast(v.d);
        if ((v.k == .fp_mla or (v.k == .fp_bin and v.x == 2)) and writes & factors != 0) break;'''),
        ('''    e.x.vec.fp_end = at.k + count;
    fpcrFast(e);
    ixcSet(e);
    e.op(W.i32_and);''',
         '''    e.x.vec.fp_end = at.k + count;
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
    } else {
        fpcrFast(e);
        ixcSet(e);
        e.op(W.i32_and);
    }'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 3: Self-Loop Invariant D-TLB Base Hoisting + Non-Consecutive Batching
# ---------------------------------------------------------------------------
if OPT_MEM_HOIST:
    # 3a. jitcore.zig: add `loop_nest: u32 = 2` on Emit + `tlbProbeHoist` helper
    edit('src/emu/jitcore.zig', [
        ('''            /// Region is statically closed (full, self-loop, or shortened): skip grow checks in chainOut.
            closed: bool = false,''',
         '''            /// Region is statically closed (full, self-loop, or shortened): skip grow checks in chainOut.
            closed: bool = false,
            /// Nesting depth of standalone self-loop `loop` (used by backEdge).
            loop_nest: u32 = 2,'''),
        ('''            pub fn tlbCheck(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64) void {
                e.tlbCheckRaw(k, pc, tlb_off, size, null, null);
                e.addr();
            }''',
         '''            pub fn tlbCheck(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64) void {
                e.tlbCheckRaw(k, pc, tlb_off, size, null, null);
                e.addr();
            }

            /// Non-faulting pre-loop D-TLB probe for `size` bytes at `I.l_va`:
            /// if mapped in single page (and code_flag == 0 for writes), stores
            /// `I.l_va + entry.add` into `dst_host`; otherwise clears `ok_local = 0`.
            pub fn tlbProbeHoist(e: *Emit, tlb_off: u64, size: u64, dst_host: u32, ok_local: u32) void {
                // Single-page containment (also rules out u64 wrap): (va & 4095) <= 4096 - size
                e.get(I.l_va);
                e.k64(4095);
                e.op(W.i64_and);
                e.k64(4096 - size);
                e.op(W.i64_le_u);
                // D-TLB tag check: entry.tag == (va >> 12) (for writes, rejects code_flag too!)
                e.get(l_cpu);
                e.get(I.l_va);
                e.k64(8);
                e.op(W.i64_shr_u);
                e.k64(dtlb_mask);
                e.op(W.i64_and);
                e.op(W.i64_add);
                e.tee(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off);
                e.get(I.l_va);
                e.k64(12);
                e.op(W.i64_shr_u);
                e.op(W.i64_eq);
                e.op(W.i32_and);
                e.open(W.@"if", W.void_t);
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off + 8);
                e.get(I.l_va);
                e.op(W.i64_add);
                e.set(dst_host);
                e.op(W.@"else");
                e.k64(0);
                e.set(ok_local);
                e.close();
            }'''),
        ('''                e.op(W.br);
                e.uleb(e.nest - 2); // the loop''',
         '''                e.op(W.br);
                e.uleb(e.nest - e.loop_nest); // the loop'''),
    ])

    # 3b. mem.zig: add LoopHoist, planSelfLoopHoists, emitHoistPrecheck, non-consecutive batch_mask!
    edit('src/a64/jit/mem.zig', [
        ('''    /// Active verified same-base single-page batch covering member[k..=batch_end].
    batch_active: bool = false,
    batch_min: i64 = 0,
    batch_end: usize = 0,
};''',
         '''    /// Active verified same-base single-page batch (non-consecutive bitmask over member[0..64]).
    batch_active: bool = false,
    batch_min: i64 = 0,
    batch_end: usize = 0,
    batch_mask: u64 = 0,
    /// Self-loop invariant hoisted D-TLB base pointers (`l_hoist0..2`).
    hoist_count: u8 = 0,
    hoist_active: bool = false,
    hoists: [3]LoopHoist = @splat(.{}),
};

pub const LoopHoist = struct {
    base: u8 = 0,
    write: bool = false,
    min_off: i64 = 0,
    max_end: i64 = 0,
};'''),
        ('''fn resolveFixed(e: *Emit, o: Op, at: At, write: bool, size: u64) u64 {
    if (e.x.mem.batch_active and at.k <= e.x.mem.batch_end) {
        const fa = fixedAccess(o).?;
        const delta: u64 = @intCast(fa.off - e.x.mem.batch_min);
        e.get(l_bhost);
        e.addr();
        if (at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
        return delta;
    }
    if (fixedAccess(o)) |f0| {
        if (!f0.writes_base and f0.off >= -4096 and f0.off <= 65536 and at.k + 1 < e.x.member.len) {
            var min_off: i64 = f0.off;
            var max_end: i64 = f0.off + @as(i64, @intCast(f0.size));
            var end_k: usize = at.k;
            var j: usize = at.k + 1;
            while (j < e.x.member.len) : (j += 1) {
                const fj = fixedAccess(e.x.member[j]) orelse break;
                if (fj.base != f0.base or fj.write != f0.write) break;
                if (fj.off < -4096 or fj.off > 65536) break;
                const nmin = @min(min_off, fj.off);
                const nmax = @max(max_end, fj.off + @as(i64, @intCast(fj.size)));
                if (nmax - nmin > 1024) break;
                min_off = nmin;
                max_end = nmax;
                end_k = j;
                if (fj.writes_base) break;
            }
            if (end_k > at.k) {
                const span: u64 = @intCast(max_end - min_off);
                vaImm(e, f0.base, @bitCast(min_off));
                tlbFastBase(e, at, write, span, f0.base == 31);
                if (e.mem32) e.op(W.i64_ext_u);
                e.tee(l_bhost);
                e.addr();
                e.x.mem.batch_active = true;
                e.x.mem.batch_min = min_off;
                e.x.mem.batch_end = end_k;
                return @intCast(f0.off - min_off);
            }
        }
    }''',
         '''/// Scan a compact self-loop (`<= 32` ops) for loop-invariant base pointers
/// whose fixed-offset accesses fit in a single <=1024 B span.
pub fn planSelfLoopHoists(e: *Emit, body: []const Op) u8 {
    if (body.len < 2 or body.len > 32) return 0;
    var written_x: u32 = 0;
    for (body) |op| {
        const fam = jit.family(op.h);
        if (fam == .none) {
            const raw = op.aux();
            const g_ok = if (@import("generic.zig").decode(raw)) |f| @import("generic.zig").enabled(e, f) else false;
            const v_ok = if (@import("vec.zig").decode(raw)) |v| @import("vec.zig").enabled(e, v) else false;
            const c_ok = if (@import("crc.zig").decode(raw)) |x| @import("crc.zig").enabled(e, x) else false;
            const z_ok = @import("../ops.zig").xzrLoad(@truncate(raw), op.imm) != null;
            if (!(g_ok or v_ok or c_ok or z_ok)) {
                return 0; // generic() fallback could touch any register or memory
            }
        }
        written_x |= jit.usage(op).write;
    }
    var hs: [3]LoopHoist = @splat(.{});
    var cnt: u8 = 0;
    for (body) |op| {
        const fa = fixedAccess(op) orelse continue;
        if (fa.writes_base or fa.base >= 32) continue;
        if ((written_x & (@as(u32, 1) << @intCast(fa.base))) != 0) continue;
        if (fa.off < -4096 or fa.off > 65536) continue;
        const f_end = fa.off + @as(i64, @intCast(fa.size));
        var merged = false;
        for (0..cnt) |i| {
            if (hs[i].base == fa.base and hs[i].write == fa.write) {
                const nmin = @min(hs[i].min_off, fa.off);
                const nmax = @max(hs[i].max_end, f_end);
                if (nmax - nmin <= 1024) {
                    hs[i].min_off = nmin;
                    hs[i].max_end = nmax;
                    merged = true;
                }
                break;
            }
        }
        if (!merged and cnt < 3) {
            hs[cnt] = .{ .base = fa.base, .write = fa.write, .min_off = fa.off, .max_end = f_end };
            cnt += 1;
        }
    }
    e.x.mem.hoists = hs;
    e.x.mem.hoist_count = cnt;
    e.x.mem.hoist_active = false;
    return cnt;
}

/// Emit pre-loop D-TLB probes for `e.x.mem.hoists[0..hoist_count]`, setting `cm.l_hoist_ok` (1/0).
pub fn emitHoistPrecheck(e: *Emit) void {
    e.k64(1);
    e.set(cm.l_hoist_ok);
    for (0..e.x.mem.hoist_count) |i| {
        const h = e.x.mem.hoists[i];
        vaImm(e, h.base, @bitCast(h.min_off));
        const tlb_off: u64 = if (h.write) jc.tlb_w_off else jc.tlb_r_off;
        const span: u64 = @intCast(h.max_end - h.min_off);
        e.tlbProbeHoist(tlb_off, span, cm.l_hoist0 + @as(u32, @intCast(i)), cm.l_hoist_ok);
    }
}

fn canBatchCross(e: *Emit, op: Op, base: u8) bool {
    const fam = jit.family(op.h);
    if (fam == .branch) return false;
    if (fam == .none) {
        const raw = op.aux();
        if (@import("generic.zig").decode(raw)) |f| {
            if (!@import("generic.zig").enabled(e, f) or f.kind == .svc or f.kind == .pauth_br) return false;
        } else if (@import("vec.zig").decode(raw)) |v| {
            if (!@import("vec.zig").enabled(e, v)) return false;
        } else if (@import("crc.zig").decode(raw)) |x| {
            if (!@import("crc.zig").enabled(e, x)) return false;
        } else if (@import("../ops.zig").xzrLoad(@truncate(raw), op.imm) == null) {
            return false; // never cross generic() or atomic
        }
    }
    // Stop if op writes the base register (including post/pre-index writebacks)
    if ((jit.usage(op).write & (@as(u32, 1) << @intCast(base))) != 0) return false;
    return true;
}

fn resolveFixed(e: *Emit, o: Op, at: At, write: bool, size: u64) u64 {
    // 1. Pre-hoisted loop-invariant base pointer: 1 raw local.get + constant memarg offset!
    if (e.x.mem.hoist_active) {
        if (fixedAccess(o)) |fa| {
            if (!fa.writes_base) {
                for (0..e.x.mem.hoist_count) |hi| {
                    const h = e.x.mem.hoists[hi];
                    if (h.base == fa.base and h.write == write and
                        fa.off >= h.min_off and fa.off + @as(i64, @intCast(fa.size)) <= h.max_end)
                    {
                        e.get(cm.l_hoist0 + @as(u32, @intCast(hi)));
                        e.addr();
                        return @intCast(fa.off - h.min_off);
                    }
                }
            }
        }
    }
    // 2. Active non-consecutive intra-block coalesced batch hit!
    if (e.x.mem.batch_active and at.k < 64 and (e.x.mem.batch_mask & (@as(u64, 1) << @intCast(at.k))) != 0) {
        const fa = fixedAccess(o).?;
        const delta: u64 = @intCast(fa.off - e.x.mem.batch_min);
        e.get(l_bhost);
        e.addr();
        if (at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
        return delta;
    }
    // 3. Start a new same-base same-direction batch (crossing pure ALU/FP/SIMD & other loads!)
    if (!e.x.mem.batch_active and at.k < 64) {
        if (fixedAccess(o)) |f0| {
            const scan_lim = if (e.x.in_skip_if) e.x.skip_limit else @min(e.x.member.len, 64);
            // Detect whether a non-SP base register is modified anywhere in this member
            // (streaming induction pointer in a loop). Never coalesce negative+positive
            // or non-power-of-two sliding spans across 4 KiB page boundaries on it!
            var base_written = false;
            if (f0.base != 31) {
                const bbit = @as(u32, 1) << @intCast(f0.base);
                for (e.x.member) |mo| {
                    if ((jit.usage(mo).write & bbit) != 0) {
                        base_written = true;
                        break;
                    }
                }
            }
            if (!f0.writes_base and f0.off >= -4096 and f0.off <= 65536 and at.k + 1 < scan_lim) {
                var min_off: i64 = f0.off;
                var max_end: i64 = f0.off + @as(i64, @intCast(f0.size));
                var end_k: usize = at.k;
                var mask: u64 = @as(u64, 1) << @intCast(at.k);
                var j: usize = at.k + 1;
                while (j < scan_lim) : (j += 1) {
                    if (e.x.skip_end[j] != 0) break;
                    const oj = e.x.member[j];
                    if (fixedAccess(oj)) |fj| {
                        if (fj.base == f0.base and fj.write == f0.write) {
                            if (fj.off < -4096 or fj.off > 65536) break;
                            const nmin = @min(min_off, fj.off);
                            const nmax = @max(max_end, fj.off + @as(i64, @intCast(fj.size)));
                            const nspan = nmax - nmin;
                            // Reject straddling-zero spans on non-SP pointers (e.g. stencil [-32..+48))
                            if (f0.base != 31 and nmin < 0 and nmax > 0) break;
                            // On loop-modified non-SP pointers, keep only small non-negative spans <= 64 B
                            if (base_written and (nmin < 0 or nspan > 64)) break;
                            if (nspan <= 1024) {
                                min_off = nmin;
                                max_end = nmax;
                                end_k = j;
                                mask |= @as(u64, 1) << @intCast(j);
                                if (fj.writes_base) break;
                                continue;
                            }
                            break;
                        }
                    }
                    if (!canBatchCross(e, oj, f0.base)) break;
                }
                const span_ok = !base_written or blk_sp: {
                    const sp: u64 = @intCast(max_end - min_off);
                    break :blk_sp (sp <= 64) and ((sp & (sp - 1)) == 0) and (@mod(min_off, @as(i64, @intCast(sp))) == 0);
                };
                if (end_k > at.k and span_ok) {
                    const span: u64 = @intCast(max_end - min_off);
                    vaImm(e, f0.base, @bitCast(min_off));
                    tlbFastBase(e, at, write, span, f0.base == 31);
                    if (e.mem32) e.op(W.i64_ext_u);
                    e.tee(l_bhost);
                    e.addr();
                    e.x.mem.batch_active = true;
                    e.x.mem.batch_min = min_off;
                    e.x.mem.batch_end = end_k;
                    e.x.mem.batch_mask = mask;
                    return @intCast(f0.off - min_off);
                }
            }
        }
    }'''),
        # Inline page-straddle split for LDP Q (eliminates 100% of 16B-aligned 4 KiB straddle handBacks!)
        ('''        .ldp_q, .ldp_q_w => {
            const off: u64 = if (o.h == .ldp_q_w and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, false, 32, o.b == 31);
                break :blk 0;
            } else resolveFixed(e, o, at, false, 32);
            keepHost(e);
            if (e.simd) {
                // Rt, then Rt2: Rt2 wins when they are equal.
                vmem(e, cm.S.v128_load, off);
                cm.setV(e, vreg(o.a));
                host(e);
                vmem(e, cm.S.v128_load, off + 16);
                cm.setV(e, vreg(o.c));
            } else {''',
         '''        .ldp_q, .ldp_q_w => {
            const is_hoisted = blk_h: {
                if (e.x.mem.hoist_active) {
                    if (fixedAccess(o)) |fa| {
                        if (!fa.writes_base) {
                            for (0..e.x.mem.hoist_count) |hi| {
                                const h = e.x.mem.hoists[hi];
                                if (h.base == fa.base and !h.write and
                                    fa.off >= h.min_off and fa.off + 32 <= h.max_end)
                                    break :blk_h true;
                            }
                        }
                    }
                }
                break :blk_h false;
            };
            const in_batch = e.x.mem.batch_active and at.k < 64 and (e.x.mem.batch_mask & (@as(u64, 1) << @intCast(at.k))) != 0;
            if (e.simd and !is_hoisted and !in_batch and o.b != 31) {
                if (o.h == .ldp_q_w) vaIndex(e, o, o.e) else vaImm(e, o.b, o.imm);
                const saved_r = e.x.mem.r_valid;
                const saved_sr = e.x.mem.sp_r_valid;
                e.get(cm.l_va);
                e.k64(4095);
                e.op(W.i64_and);
                e.k64(4096 - 32);
                e.op(W.i64_le_u);
                e.open(W.@"if", W.void_t);
                tlbFastBase(e, at, false, 32, false);
                keepHost(e);
                vmem(e, cm.S.v128_load, 0);
                cm.setV(e, vreg(o.a));
                host(e);
                vmem(e, cm.S.v128_load, 16);
                cm.setV(e, vreg(o.c));
                e.op(W.@"else");
                // Page-straddle split: check & load BOTH 16-byte halves into scratch before committing (fault-exact!)
                e.get(cm.l_va);
                e.set(cm.l_t);
                e.tlbCheck(at.k, at.pc, jc.tlb_r_off, 16);
                vmem(e, cm.S.v128_load, 0);
                e.set(cm.l_q);
                e.get(cm.l_t);
                e.k64(16);
                e.op(W.i64_add);
                e.set(cm.l_va);
                e.tlbCheck(at.k, at.pc, jc.tlb_r_off, 16);
                vmem(e, cm.S.v128_load, 0);
                e.set(cm.l_q + 1);
                e.get(cm.l_q);
                cm.setV(e, vreg(o.a));
                e.get(cm.l_q + 1);
                cm.setV(e, vreg(o.c));
                e.close();
                e.x.mem.r_valid = saved_r;
                e.x.mem.sp_r_valid = saved_sr;
                if (o.h == .ldp_q_w) writeback(e, o);
                return;
            }
            const off: u64 = if (o.h == .ldp_q_w and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, false, 32, o.b == 31);
                break :blk 0;
            } else resolveFixed(e, o, at, false, 32);
            keepHost(e);
            if (e.simd) {
                // Rt, then Rt2: Rt2 wins when they are equal.
                vmem(e, cm.S.v128_load, off);
                cm.setV(e, vreg(o.a));
                host(e);
                vmem(e, cm.S.v128_load, off + 16);
                cm.setV(e, vreg(o.c));
            } else {'''),
    ])

    # Don't mutate !persist r_valid/w_valid inside an `if`-skip body (since taken arm skips it!)
    if OPT_SHORT_IF:
        edit('src/a64/jit/mem.zig', [
            ('''    if (!valid) {
        if (more) {''',
             '''    if (!valid) {
        if (more and !e.x.in_skip_if) {'''),
        ])

# ---------------------------------------------------------------------------
# Pillar 4 + Wiring Pillar 1 & 3 into jitcore.zig:
# - Standalone self-loop hoist + short_if loop
# - Direct forward structured `br` in emitMembersOf (v1 & v2!)
# - Unpolled forward non-header `checkedEntry`
# - Cross-page in-region pure leaf-call (`BL`..`RET X30`) inlining!
# ---------------------------------------------------------------------------
if OPT_SHORT_IF or OPT_MEM_HOIST or OPT_REGION_FLOW:
    # Add `list_len` to Region for direct forward structured `br` target depth
    edit('src/emu/jitcore.zig', [
        ('''    /// Nesting levels of the dispatch loop and of the current member's loop.
    top: u32 = 0,
    self: u32 = 0,''',
         '''    /// Nesting levels of the dispatch loop and of the current member's loop.
    top: u32 = 0,
    self: u32 = 0,
    /// Number of members in the active emitMembersOf `list` (for direct forward `br`).
    list_len: u32 = 0,
    /// Position of `cur` inside the active `list`.
    cur_pos: u32 = 0,'''),
    ])

    # Wire standalone emitModuleEx loop (self-loop hoisting + short_if!)
    old_standalone = '''            e.open(W.block, W.void_t); // exit
            if (rg) |r| emitMembers(&e, cpu, r) else {
                if (self_loop) e.open(W.loop, W.void_t);
                var pc = b.pc;
                for (all[0..u], 0..) |o, k| {
                    I.emitOp(&e, o, k, pc, b, self_loop);
                    pc = I.nextPc(o, pc);
                }
                if (!full) e.handBack(u, pc);
                if (self_loop) e.close();
            }
            e.close();'''

    new_standalone = '''            e.open(W.block, W.void_t); // exit
            if (rg) |r| emitMembers(&e, cpu, r) else {
                if (comptime @hasDecl(I, "planShortIf")) I.planShortIf(&e, all[0..u], b.pc);
                const n_hoists: u8 = if (self_loop and comptime @hasDecl(I.mem, "planSelfLoopHoists"))
                    I.mem.planSelfLoopHoists(&e, all[0..u])
                else
                    0;
                if (n_hoists > 0) {
                    I.mem.emitHoistPrecheck(&e);
                    e.get(I.cm.l_hoist_ok);
                    e.op(W.i64_eqz);
                    e.op(W.i32_eqz);
                    e.open(W.@"if", W.void_t);
                    // Hoisted fast loop
                    I.beginMember(&e, all[0..u]);
                    if (comptime @hasDecl(I, "planShortIf")) I.planShortIf(&e, all[0..u], b.pc);
                    _ = I.mem.planSelfLoopHoists(&e, all[0..u]);
                    e.x.mem.hoist_active = true;
                    e.open(W.loop, W.void_t);
                    e.loop_nest = e.nest;
                    {
                        var pc = b.pc;
                        var k: usize = 0;
                        while (k < u) {
                            if (comptime @hasDecl(I, "emitShortIf")) {
                                if (k < 64 and e.x.skip_end[k] != 0) {
                                    const j: usize = e.x.skip_end[k];
                                    pc = I.emitShortIf(&e, all[0..u], k, j, pc, b, self_loop);
                                    k = j;
                                    continue;
                                }
                            }
                            I.emitOp(&e, all[k], k, pc, b, self_loop);
                            pc = I.nextPc(all[k], pc);
                            k += 1;
                        }
                    }
                    e.close();
                    e.op(W.@"else");
                    // Unhoisted exact fallback loop
                    I.beginMember(&e, all[0..u]);
                    if (comptime @hasDecl(I, "planShortIf")) I.planShortIf(&e, all[0..u], b.pc);
                    e.x.mem.hoist_active = false;
                    e.open(W.loop, W.void_t);
                    e.loop_nest = e.nest;
                    {
                        var pc = b.pc;
                        var k: usize = 0;
                        while (k < u) {
                            if (comptime @hasDecl(I, "emitShortIf")) {
                                if (k < 64 and e.x.skip_end[k] != 0) {
                                    const j: usize = e.x.skip_end[k];
                                    pc = I.emitShortIf(&e, all[0..u], k, j, pc, b, self_loop);
                                    k = j;
                                    continue;
                                }
                            }
                            I.emitOp(&e, all[k], k, pc, b, self_loop);
                            pc = I.nextPc(all[k], pc);
                            k += 1;
                        }
                    }
                    e.close();
                    e.close();
                } else {
                    if (self_loop) {
                        e.open(W.loop, W.void_t);
                        e.loop_nest = e.nest;
                    }
                    var pc = b.pc;
                    var k: usize = 0;
                    while (k < u) {
                        if (comptime @hasDecl(I, "emitShortIf")) {
                            if (k < 64 and e.x.skip_end[k] != 0) {
                                const j: usize = e.x.skip_end[k];
                                pc = I.emitShortIf(&e, all[0..u], k, j, pc, b, self_loop);
                                k = j;
                                continue;
                            }
                        }
                        I.emitOp(&e, all[k], k, pc, b, self_loop);
                        pc = I.nextPc(all[k], pc);
                        k += 1;
                    }
                    if (!full) e.handBack(u, pc);
                    if (self_loop) e.close();
                }
            }
            e.close();'''
    # Expose `pub const cm = @import("common.zig");` in emit.zig so jitcore can access I.cm.l_hoist_ok
    edit('src/a64/jit/emit.zig', [
        ('''const cm = @import("common.zig");''',
         '''pub const cm = @import("common.zig");'''),
    ])
    edit('src/emu/jitcore.zig', [(old_standalone, new_standalone)])

if OPT_REGION_FLOW:
    # 4a. Direct forward structured `br` in toMember when target_pos > rg.cur_pos!
    edit('src/emu/jitcore.zig', [
        ('''                if (e.v2 and rg.cl[t] != rg.cl[rg.cur]) return e.transferV2(rg, t);
                e.k64(2 * @as(u64, if (e.v2) rg.pos[t] else t));
                e.set(l_next);
                e.site = 2;
                I.sync(e);
                e.op(W.br);
                e.uleb(e.nest - rg.top);''',
         '''                if (e.v2 and rg.cl[t] != rg.cl[rg.cur]) return e.transferV2(rg, t);
                const t_pos: u32 = @intCast(if (e.v2) rg.pos[t] else t);
                if (t_pos > rg.cur_pos and rg.list_len > t_pos) {
                    // Direct structured forward `br` straight to member `t`'s open checkedEntry block!
                    e.site = 2;
                    I.sync(e);
                    e.op(W.br);
                    e.uleb(e.nest - (rg.top + 2 * (rg.list_len - t_pos)));
                    return;
                }
                e.k64(2 * @as(u64, t_pos));
                e.set(l_next);
                e.site = 2;
                I.sync(e);
                e.op(W.br);
                e.uleb(e.nest - rg.top);'''),
    ])

    # 4b. Unpolled non-back-edge checkedEntry + Cross-page Leaf-Call Inlining + Short-If + Self-Loop Hoisting inside emitMember!
    edit('src/emu/jitcore.zig', [
        ('''        fn emitMembersOf(e: *Emit, cpu: *Cpu, rg: *Region, list: []const u8) void {
            const k = list.len;
            e.open(W.loop, W.void_t);
            rg.top = e.nest;
            for (0..2 * k) |_| e.open(W.block, W.void_t);
            e.get(l_next);
            e.op(W.i32_wrap);
            e.op(W.br_table);
            e.uleb(2 * k);
            for (0..2 * k) |i| e.uleb(i);
            e.uleb(2 * k - 1);
            for (list) |m| {
                e.close();
                checkedEntry(e, rg, m);
                e.close();
                emitMember(e, cpu, rg, m);
            }
            e.close();
        }

        fn emitMember(e: *Emit, cpu: *Cpu, rg: *Region, m: usize) void {
            const b = rg.block(m);
            const all = I.ops(cpu, b);
            var u: usize = 0;
            while (u < all.len and I.supported(all[u])) u += 1;
            rg.cur = m;
            // A member may be entered first: its own state starts afresh.
            I.beginMember(e, all[0..u]);
            e.k64(m);
            e.set(l_cur);
            e.open(W.loop, W.void_t);
            rg.self = e.nest;
            // A self-loop (a guest: its home is a module of its own) branches
            // back to its start through `backEdge`, as in that module.
            const self_loop = u == all.len and I.selfLoop(all[all.len - 1], b);
            var pc = b.pc;
            for (all[0..u], 0..) |o, k| {
                I.emitOp(e, o, k, pc, b, self_loop);
                pc = I.nextPc(o, pc);
            }
            if (u < all.len) {
                e.handBack(u, pc);
            } else {
                // The terminator set l_npc (and l_code = done): continue at a member.
                I.memberTail(e, rg, b, all[all.len - 1]);
                e.statInc(Jx.region_out);
                e.brExit();
            }
            e.close();
        }

        /// Member m's checked entry (see above): checks, charge, then fall through
        /// into m; or return to `run` with pc = m's start.
        fn checkedEntry(e: *Emit, rg: *Region, m: usize) void {
            const b = rg.block(m);
            const bit = @as(u64, 1) << @intCast(if (e.v2) rg.pos[m] else m);
            // At every entry: nothing stops it, the budget covers it.
            I.poll(e);
            e.get(l_jl);
            e.k64(b.ninsn);
            e.op(W.i64_lt_u);
            e.op(W.i32_or);
            e.open(W.@"if", W.void_t);''',
         '''        /// Return true if member `c` of `rg` is a compact pure leaf returning via RET X30
        /// (no branches, no generic() fallback, does not write X30, <= 16 ops).
        fn isPureLeafMember(e: *Emit, cpu: *Cpu, rg: *Region, c: usize, caller_m: usize) bool {
            if (c == caller_m) return false;
            if (e.v2 and rg.cl[c] != rg.cl[caller_m]) return false;
            const cb = rg.block(c);
            const call_ops = I.ops(cpu, cb);
            if (call_ops.len == 0 or call_ops.len > 16) return false;
            const last = call_ops[call_ops.len - 1];
            if (last.h != .br or last.b != 30) return false;
            for (call_ops[0 .. call_ops.len - 1]) |co| {
                if (!I.supported(co)) return false;
                const fam = I.family(co.h);
                if (fam == .branch) return false;
                if (fam == .none) {
                    const raw = co.aux();
                    if (@import("../a64/jit/generic.zig").decode(raw)) |f| {
                        if (f.kind == .svc or f.kind == .pauth_br or f.kind == .msr_fp) return false;
                    } else if (@import("../a64/jit/vec.zig").decode(raw) == null and
                        @import("../a64/jit/crc.zig").decode(raw) == null and
                        @import("../a64/ops.zig").xzrLoad(@truncate(raw), co.imm) == null)
                    {
                        return false;
                    }
                }
                if ((I.usage(co).write & (@as(u32, 1) << 30)) != 0) return false;
            }
            return true;
        }

        fn emitMembersOf(e: *Emit, cpu: *Cpu, rg: *Region, list: []const u8) void {
            const k = list.len;
            // Compute which members in `list` require `*irqp`/`code_epoch` polling:
            // position 0, any target of a back-edge/indirect jump, or whenever
            // forward straight-line distance from the last poll exceeds 48 insns.
            var pos_of: [max_members]i16 = @splat(-1);
            for (list, 0..) |m, pi| pos_of[m] = @intCast(pi);
            var needs_poll: [max_members]bool = @splat(false);
            if (k > 0) needs_poll[0] = true;
            for (list, 0..) |m, src_pos| {
                const mb = rg.block(m);
                const mops = I.ops(cpu, mb);
                for (mops) |mo| {
                    if (!I.supported(mo)) break;
                    if (I.indirect(mo)) {
                        for (0..k) |pi| needs_poll[pi] = true;
                        break;
                    }
                    for (I.targets(mo, mb)) |t| if (t) |tpc| if (rg.memberAt(tpc)) |tm| {
                        const tp = pos_of[tm];
                        if (tp >= 0 and tp <= @as(i16, @intCast(src_pos))) {
                            needs_poll[@intCast(tp)] = true;
                        }
                    };
                }
            }
            // Enforce <= 48 insns max forward distance between polls (guarantees <= 64-insn SMP coherence).
            var dist: [max_members]u32 = @splat(0);
            for (list, 0..) |m, pi| {
                if (needs_poll[pi]) {
                    dist[pi] = rg.block(m).ninsn;
                } else if (dist[pi] + rg.block(m).ninsn > 48) {
                    needs_poll[pi] = true;
                    dist[pi] = rg.block(m).ninsn;
                } else {
                    dist[pi] += rg.block(m).ninsn;
                }
                const mb = rg.block(m);
                const mops = I.ops(cpu, mb);
                for (mops) |mo| {
                    if (!I.supported(mo)) break;
                    for (I.targets(mo, mb)) |t| if (t) |tpc| if (rg.memberAt(tpc)) |tm| {
                        const tp = pos_of[tm];
                        if (tp > @as(i16, @intCast(pi))) {
                            const tu: usize = @intCast(tp);
                            if (dist[pi] > dist[tu]) dist[tu] = dist[pi];
                        }
                    };
                }
            }

            e.open(W.loop, W.void_t);
            rg.top = e.nest;
            rg.list_len = @intCast(k);
            for (0..2 * k) |_| e.open(W.block, W.void_t);
            e.get(l_next);
            e.op(W.i32_wrap);
            e.op(W.br_table);
            e.uleb(2 * k);
            for (0..2 * k) |i| e.uleb(i);
            e.uleb(2 * k - 1);
            for (list, 0..) |m, pi| {
                rg.cur_pos = @intCast(pi);
                e.close();
                checkedEntry(e, rg, m, needs_poll[pi]);
                e.close();
                emitMember(e, cpu, rg, m);
            }
            e.close();
        }

        fn emitMember(e: *Emit, cpu: *Cpu, rg: *Region, m: usize) void {
            const b = rg.block(m);
            const all = I.ops(cpu, b);
            var u: usize = 0;
            while (u < all.len and I.supported(all[u])) u += 1;
            rg.cur = m;
            // A member may be entered first: its own state starts afresh.
            I.beginMember(e, all[0..u]);
            if (comptime @hasDecl(I, "planShortIf")) I.planShortIf(e, all[0..u], b.pc);
            e.k64(m);
            e.set(l_cur);

            // A self-loop (a guest: its home is a module of its own) branches
            // back to its start through `backEdge`, as in that module.
            const self_loop = u == all.len and I.selfLoop(all[all.len - 1], b);
            const n_hoists: u8 = if (self_loop and comptime @hasDecl(I.mem, "planSelfLoopHoists"))
                I.mem.planSelfLoopHoists(e, all[0..u])
            else
                0;
            if (n_hoists > 0) {
                I.mem.emitHoistPrecheck(e);
                e.get(I.cm.l_hoist_ok);
                e.op(W.i64_eqz);
                e.op(W.i32_eqz);
                e.open(W.@"if", W.void_t);
                // Hoisted fast self-loop member
                I.beginMember(e, all[0..u]);
                if (comptime @hasDecl(I, "planShortIf")) I.planShortIf(e, all[0..u], b.pc);
                _ = I.mem.planSelfLoopHoists(e, all[0..u]);
                e.x.mem.hoist_active = true;
                e.open(W.loop, W.void_t);
                rg.self = e.nest;
                emitMemberOps(e, cpu, rg, m, b, all, u, self_loop, 0, 28);
                e.close();
                e.op(W.@"else");
                // Unhoisted fallback self-loop member
                I.beginMember(e, all[0..u]);
                if (comptime @hasDecl(I, "planShortIf")) I.planShortIf(e, all[0..u], b.pc);
                e.x.mem.hoist_active = false;
                e.open(W.loop, W.void_t);
                rg.self = e.nest;
                emitMemberOps(e, cpu, rg, m, b, all, u, self_loop, 0, 28);
                e.close();
                e.close();
                return;
            }

            e.open(W.loop, W.void_t);
            rg.self = e.nest;
            if (u == all.len and !self_loop and all[u - 1].h == .bl) {
                if (rg.memberAt(all[u - 1].imm)) |c| {
                    if (isPureLeafMember(e, cpu, rg, c, m)) {
                        e.k64(m);
                        e.set(l_cur);
                    }
                }
            }
            emitMemberOps(e, cpu, rg, m, b, all, u, self_loop, 0, 28);
            e.close();
        }

        fn canInlineReturnCont(e: *Emit, cpu: *Cpu, rg: *Region, r: usize, outer_m: usize, leaf_c: usize, ops_left: usize) bool {
            if (r == outer_m or r == leaf_c) return false;
            if (e.v2 and rg.cl[r] != rg.cl[outer_m]) return false;
            const rb = rg.block(r);
            const rops = I.ops(cpu, rb);
            if (rops.len == 0 or rops.len > ops_left) return false;
            for (rops) |ro| {
                if (!I.supported(ro)) return false;
            }
            const last = rops[rops.len - 1];
            if (I.selfLoop(last, rb)) return false;
            // Inline continuation when it chains into another pure leaf BL OR closes a loop back to outer_m!
            if (last.h == .bl) {
                if (rg.memberAt(last.imm)) |c2| {
                    if (isPureLeafMember(e, cpu, rg, c2, outer_m)) return true;
                }
            }
            const outer_pc = rg.block(outer_m).pc;
            for (I.targets(last, rb)) |t| if (t) |tpc| {
                if (tpc == outer_pc) return true;
            };
            return false;
        }

        fn emitMemberOps(e: *Emit, cpu: *Cpu, rg: *Region, outer_m: usize, b: *const Block, all: []const Op, u: usize, self_loop: bool, depth: u8, ops_left: usize) void {
            // Check for in-region pure leaf-call (`BL callee` where callee is a pure RET X30 member)
            const leaf_callee: ?usize = if (u == all.len and !self_loop and all[u - 1].h == .bl) blk: {
                if (rg.memberAt(all[u - 1].imm)) |c| {
                    if (isPureLeafMember(e, cpu, rg, c, outer_m)) break :blk c;
                }
                break :blk null;
            } else null;

            const body_u = if (leaf_callee != null) u - 1 else u;
            var pc = b.pc;
            var k: usize = 0;
            while (k < body_u) {
                if (comptime @hasDecl(I, "emitShortIf")) {
                    if (k < 64 and e.x.skip_end[k] != 0 and e.x.skip_end[k] <= body_u) {
                        const j: usize = e.x.skip_end[k];
                        pc = I.emitShortIf(e, all[0..u], k, j, pc, b, self_loop);
                        k = j;
                        continue;
                    }
                }
                I.emitOp(e, all[k], k, pc, b, self_loop);
                pc = I.nextPc(all[k], pc);
                k += 1;
            }

            if (leaf_callee) |c| {
                // Inline BL + pure leaf body + direct return to b.end_pc (zero br_table / RET dispatch!)
                const cb = rg.block(c);
                const c_ops = I.ops(cpu, cb);
                e.k64(b.end_pc);
                I.cm.set(e, 30);
                e.site = 2;
                I.sync(e);
                // Validate budget & tgen for leaf member `c` (no I.poll on leaf entry)
                checkedEntry(e, rg, c, false);
                e.k64(c);
                e.set(l_cur);
                rg.cur = c;
                I.beginMember(e, c_ops[0 .. c_ops.len - 1]);
                var cpc = cb.pc;
                for (c_ops[0 .. c_ops.len - 1], 0..) |co, ck| {
                    I.emitOp(e, co, ck, cpc, cb, false);
                    cpc = I.nextPc(co, cpc);
                }
                rg.cur = outer_m;
                // RET X30 returns straight to b.end_pc (X30 was not modified by leaf)
                if (rg.memberAt(b.end_pc)) |r| {
                    const rem = ops_left -| (c_ops.len - 1);
                    if (depth < 2 and canInlineReturnCont(e, cpu, rg, r, outer_m, c, rem)) {
                        const rb = rg.block(r);
                        const rops = I.ops(cpu, rb);
                        e.site = 2;
                        I.sync(e);
                        checkedEntry(e, rg, r, false);
                        e.k64(r);
                        e.set(l_cur);
                        I.beginMember(e, rops);
                        if (comptime @hasDecl(I, "planShortIf")) I.planShortIf(e, rops, rb.pc);
                        emitMemberOps(e, cpu, rg, outer_m, rb, rops, rops.len, false, depth + 1, rem -| rops.len);
                        return;
                    }
                    e.toMember(rg, r);
                } else {
                    e.exit(b.end_pc, code_done);
                    e.statInc(Jx.region_out);
                    e.brExit();
                }
                return;
            }

            if (u < all.len) {
                e.handBack(u, pc);
            } else {
                // The terminator set l_npc (and l_code = done): continue at a member.
                I.memberTail(e, rg, b, all[all.len - 1]);
                e.statInc(Jx.region_out);
                e.brExit();
            }
        }

        /// Member m's checked entry (see above): checks, charge, then fall through
        /// into m; or return to `run` with pc = m's start.
        fn checkedEntry(e: *Emit, rg: *Region, m: usize, do_poll: bool) void {
            const b = rg.block(m);
            const bit = @as(u64, 1) << @intCast(if (e.v2) rg.pos[m] else m);
            // Poll `*irqp`/`code_epoch` on back-edges and every <= 48 insns; always check budget.
            if (do_poll) {
                I.poll(e);
                e.get(l_jl);
                e.k64(b.ninsn);
                e.op(W.i64_lt_u);
                e.op(W.i32_or);
            } else {
                e.get(l_jl);
                e.k64(b.ninsn);
                e.op(W.i64_lt_u);
            }
            e.open(W.@"if", W.void_t);'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 5: Module-Cached SMP Code-Epoch Locals (`l_ep_ptr`, `l_seen_ep`)
# Eliminates 2 dependent memory loads on every loop back-edge, checkedEntry,
# and chainOut in 16-CPU SMP (-Dkwemu-atomics=true) builds.
# ---------------------------------------------------------------------------
if OPT_POLL_CACHE:
    edit('src/a64/jit/emit.zig', [
        ('''    mem.initModule(e);
}

// ---- the core's hooks''',
         '''    if (tier.multi_cpu) {
        e.get(jc.l_cpu);
        e.addr();
        e.mem(W.i64_load, 3, a64_off + @offsetOf(state.Priv, "epoch_ptr"));
        e.set(cm.l_ep_ptr);
        e.get(jc.l_cpu);
        e.addr();
        e.mem(W.i64_load, 3, a64_off + @offsetOf(state.Priv, "seen_epoch"));
        e.set(cm.l_seen_ep);
    }
    mem.initModule(e);
}

// ---- the core's hooks'''),
        ('''    mem.initModule(e);
}

pub fn prologue(''',
         '''    if (tier.multi_cpu) {
        e.get(jc.l_cpu);
        e.addr();
        e.mem(W.i64_load, 3, a64_off + @offsetOf(state.Priv, "epoch_ptr"));
        e.set(cm.l_ep_ptr);
        e.get(jc.l_cpu);
        e.addr();
        e.mem(W.i64_load, 3, a64_off + @offsetOf(state.Priv, "seen_epoch"));
        e.set(cm.l_seen_ep);
    }
    mem.initModule(e);
}

pub fn prologue('''),
        ('''pub fn poll(e: *Emit) void {
    e.irqWord();
    if (!tier.multi_cpu) return;
    e.get(jc.l_cpu);
    e.addr();
    e.mem(W.i64_load, 3, a64_off + @offsetOf(state.Priv, "epoch_ptr"));
    e.addr();
    // A plain load on a shared memory too (tier.epochNow says why).
    e.mem(W.i64_load, 3, 0);
    e.get(jc.l_cpu);
    e.addr();
    e.mem(W.i64_load, 3, a64_off + @offsetOf(state.Priv, "seen_epoch"));
    e.op(W.i64_ne);
    e.op(W.i32_or);
}''',
         '''pub fn poll(e: *Emit) void {
    e.irqWord();
    if (!tier.multi_cpu) return;
    e.get(cm.l_ep_ptr);
    e.addr();
    // A plain load on a shared memory too (tier.epochNow says why).
    e.mem(W.i64_load, 3, 0);
    e.get(cm.l_seen_ep);
    e.op(W.i64_ne);
    e.op(W.i32_or);
}'''),
    ])

# ---------------------------------------------------------------------------
# Append kw-v19-opt-test.zig unit tests to src/a64/jit/tests.zig
# ---------------------------------------------------------------------------
test_src = Path(__file__).resolve().parent / 'kw-v19-opt-test.zig'
if test_src.exists():
    p = target / 'src/a64/jit/tests.zig'
    p.write_text(p.read_text() + '\n' + test_src.read_text())

print(f'Applied kw-v19-opt (short_if={OPT_SHORT_IF}, fp_fast={OPT_FP_FAST}, mem_hoist={OPT_MEM_HOIST}, region_flow={OPT_REGION_FLOW}, poll_cache={OPT_POLL_CACHE}) to {target}')
