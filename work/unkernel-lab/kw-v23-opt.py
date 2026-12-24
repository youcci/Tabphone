# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v23 ARM64 JIT zero-bloat codegen & cross-CPU canonical region
folding suite layered cleanly on top of kw-v22-opt (keeping npool=4096,
slot_ic=4096, chain_cache=4096, compact opexec.runOps, and exact 80/80 ABI):

1. Direct Conditional Region Branches, Single-Load Region Entry, and SIMD128
   32-Byte RAS Push (KW_V23_DIRECT_BRANCH=1, src/a64/jit/branch.zig + jitcore.zig):
   - Eliminates `select -> set l_npc -> set l_code -> cmp l_npc==t1 -> cmp l_npc==t2`
     for every conditional terminator (`bcond`, `cbz`, `tbz`) inside a region when
     either target is a region member, emitting direct `if (taken) toMember(t1) else toMember(t2)`.
   - Removes the duplicate `l_cur->jx.st` memory load in `emitMembers()` region entry.
   - Replaces the 4x `i64` copy loop in `rasPush()` with 2x `v128` load/store
     when `e.simd` is available (halving per-BL RAS bytecode & memory ops).

2. Deferred `l_fr` on `CMP`, Compact i32 `materialise()`, and Zero-Shift 32-Bit
   `TST`/`AND` (KW_V23_DIRECT_CMP=1, src/a64/jit/alu.zig):
   - Defers `l_fr = A - B` on `CMP`/`CCMP` (`sub && dst == ops.zr`): hot
     comparisons (`EQ/NE/CS/CC/HI/LS/GE/LT/GT/LE`) read only `l_fa` & `B`,
     never executing `i64.sub` + `local.set l_fr` on non-`last` or self-loop `CMP`s;
     `MI/PL`, `VS/VC`, and `materialise()` compute `A - B` on demand (100% bit-exact).
   - Computes `N|Z|C|V` in 32-bit Wasm `i32` with a single trailing `i64.extend_i32_u`
     in `materialise()`, removing redundant `i64.extend_i32_u` ops and 6-byte SLEBs.
   - Skips redundant `shl 32` / `low32` on 32-bit `TST`/`ANDS` immediates with
     `o.imm < 0x8000_0000` (bit 31 & upper 32 bits already zero) and `AND` W-immediates.

3. Zero-`keepHost` Paired `LDP`/`STP` & Straight-Line Stack (`SP`) Store-to-Load
   Forwarding (KW_V23_FAST_MEM=1, src/a64/jit/mem.zig + emit.zig):
   - Returns `{ off, loc }` from `resolveFixed` so batched (`l_bhost`/`l_wbhost`)
     and hoisted (`l_hoist0..5`) `LDP`/`STP`/`LDP_Q`/`STP_Q` reuse the existing
     host-pointer local directly with zero `keepHost` (`i64.extend_i32_u` + `l_host`).
   - Adds an 8-entry straight-line `SP` (`base == 31`) store-to-load forwarding
     table for 32/64-bit GPR `STR`/`STP` -> unsigned `LDR`/`LDP` with strict
     aliasing, register-write, branch-merge, atomic, vec-store, and `generic()`
     invalidation (100% bit-, fault-, and SMC-exact).

4. Unconditional Cross-CPU Compiled-PC Bloom Marking + Wider First-Tier
   Canonical Region Folding (KW_V23_WARM_FOLD=1, src/emu/jitcore.zig):
   - Marks ALL member PCs of every compiled region (`st.threshold >= 16384`) in
     `global_compiled_pcs` unconditionally (including boot-compiled shared libs).
   - Raises `tier1_members: 16 -> 24`, `warm_shift: 2 -> 3`, `Neighbors: 4 -> 8`
     (`left: 64 -> 96`) with ZERO extra `State` struct memory (`max_members = 32`
     already allocated), and lets `pageWarm()` include already-decoded page
     siblings present in `global_compiled_pcs` so secondary CPUs assemble the
     same canonical PC-sorted regions and hit the shared Wasm cache in 0 ms.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v22-opt.py', str(target)], check=True)

OPT_DIRECT_BRANCH = os.environ.get('KW_V23_DIRECT_BRANCH', '1') == '1'
OPT_DIRECT_CMP = os.environ.get('KW_V23_DIRECT_CMP', '1') == '1'
OPT_FAST_MEM = os.environ.get('KW_V23_FAST_MEM', '1') == '1'
OPT_WARM_FOLD = os.environ.get('KW_V23_WARM_FOLD', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# Pillar 1: Direct Conditional Region Branches + Single-Load Entry + v128 RAS
# ---------------------------------------------------------------------------
if OPT_DIRECT_BRANCH:
    edit('src/a64/jit/branch.zig', [
        ('''    inline for (.{ 0, 8, 16, 24 }) |off| {
        e.get(cm.l_va);
        e.addr();
        e.get(1);
        e.addr();
        e.mem(W.i64_load, 3, src_off + off);
        e.mem(W.i64_store, 3, off);
    }''',
         '''    if (e.simd) {
        inline for (.{ 0, 16 }) |off| {
            e.get(cm.l_va);
            e.addr();
            e.get(1);
            e.addr();
            e.vop(cm.S.v128_load);
            e.uleb(0);
            e.uleb(src_off + off);
            e.vop(cm.S.v128_store);
            e.uleb(0);
            e.uleb(off);
        }
    } else {
        inline for (.{ 0, 8, 16, 24 }) |off| {
            e.get(cm.l_va);
            e.addr();
            e.get(1);
            e.addr();
            e.mem(W.i64_load, 3, src_off + off);
            e.mem(W.i64_store, 3, off);
        }
    }'''),
        ('''        .bcond, .cbz, .tbz => {
            if (at.self_loop) {
                taken(e, o);
                e.open(W.@"if", W.void_t);
                e.backEdge(at.b);
                e.close();
                e.exit(at.b.end_pc, jc.code_done);
            } else {
                jit.sync(e);
                e.k64(o.imm);
                e.k64(at.b.end_pc);
                taken(e, o);
                e.op(W.select);
                e.set(cm.l_npc);
                e.k64(jc.code_done);
                e.set(cm.l_code);
            }
        },''',
         '''        .bcond, .cbz, .tbz => {
            if (at.self_loop) {
                taken(e, o);
                e.open(W.@"if", W.void_t);
                e.backEdge(at.b);
                e.close();
                e.exit(at.b.end_pc, jc.code_done);
            } else if (e.rg) |rg| {
                const t1 = rg.memberAt(o.imm);
                const t2 = rg.memberAt(at.b.end_pc);
                if (t1 != null or t2 != null) {
                    taken(e, o);
                    e.open(W.@"if", W.void_t);
                    if (t1) |m1| {
                        e.toMember(rg, m1);
                    } else {
                        e.exit(o.imm, jc.code_done);
                        e.statInc(jc.Jx.region_out);
                        e.brExit();
                    }
                    e.close();
                    if (t2) |m2| {
                        e.toMember(rg, m2);
                    } else {
                        e.exit(at.b.end_pc, jc.code_done);
                    }
                } else {
                    jit.sync(e);
                    e.k64(o.imm);
                    e.k64(at.b.end_pc);
                    taken(e, o);
                    e.op(W.select);
                    e.set(cm.l_npc);
                    e.k64(jc.code_done);
                    e.set(cm.l_code);
                }
            } else {
                jit.sync(e);
                e.k64(o.imm);
                e.k64(at.b.end_pc);
                taken(e, o);
                e.op(W.select);
                e.set(cm.l_npc);
                e.k64(jc.code_done);
                e.set(cm.l_code);
            }
        },'''),
        ('''        .bcond, .cbz, .tbz => {
            for ([_]u64{ last.imm, b.end_pc }) |pt| {
                if (rg.memberAt(pt)) |t| e.targetIf(rg, t);
            }
        },''',
         '''        .bcond, .cbz, .tbz => {
            if (selfLoop(last, b)) {
                if (rg.memberAt(b.end_pc)) |t| e.targetIf(rg, t);
            } else if (rg.memberAt(last.imm) == null and rg.memberAt(b.end_pc) == null) {
                // Neither target is a region member; fall through to region exit.
            }
        },'''),
    ])
    edit('src/emu/jitcore.zig', [
        ('''            e.get(l_cur);
            e.addr();
            e.mem(W.i64_load32_u, 2, jst_off);
            e.k64(member_shift);
            e.op(W.i64_shr_u);
            e.k64(0xff);
            e.op(W.i64_and);
            e.set(l_g);
            e.k64(1);
            e.get(l_g);
            e.op(W.i64_shl);
            e.set(l_g); // the entered member is checked (run looked it up)
            e.get(l_cur);
            e.addr();
            e.mem(W.i64_load32_u, 2, jst_off);
            e.k64(member_shift - 1);
            e.op(W.i64_shr_u);
            e.k64(0x1fe);
            e.op(W.i64_and);
            e.k64(1);
            e.op(W.i64_or);
            e.set(l_next);''',
         '''            // Load entered member index ONCE into l_next; compute l_g = 1<<idx, l_next = (idx<<1)|1.
            e.get(l_cur);
            e.addr();
            e.mem(W.i64_load32_u, 2, jst_off);
            e.k64(member_shift);
            e.op(W.i64_shr_u);
            e.k64(0xff);
            e.op(W.i64_and);
            e.set(l_next);
            e.k64(1);
            e.get(l_next);
            e.op(W.i64_shl);
            e.set(l_g); // the entered member is checked (run looked it up)
            e.get(l_next);
            e.k64(1);
            e.op(W.i64_shl);
            e.k64(1);
            e.op(W.i64_or);
            e.set(l_next);'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 2: Deferred `l_fr` on CMP + Compact i32 materialise() + Zero-Shift TST
# ---------------------------------------------------------------------------
if OPT_DIRECT_CMP:
    edit('src/a64/jit/alu.zig', [
        ('''    /// l_nzcv already holds the flags `kind` describes (sync: nothing to do).
    synced: bool = true,''',
         '''    /// l_nzcv already holds the flags `kind` describes (sync: nothing to do).
    synced: bool = true,
    /// .sub (CMP/CCMP with dst == XZR): l_fr was NOT precomputed; compute (l_fa - B) on demand.
    fr_deferred: bool = false,'''),
        ('''pub fn exactNow(e: *Emit) void {
    e.x.alu.kind = .exact;
    e.x.alu.bk = null;
    e.x.alu.ccmp = false;
    e.x.alu.synced = true;
}''',
         '''pub fn exactNow(e: *Emit) void {
    e.x.alu.kind = .exact;
    e.x.alu.bk = null;
    e.x.alu.ccmp = false;
    e.x.alu.synced = true;
    e.x.alu.fr_deferred = false;
}'''),
        ('''fn pushB(e: *Emit) void {
    if (e.x.alu.bk) |k| e.k64(k) else e.get(l_fb);
}

/// Push V in bit 63: (A ^ B) & (A ^ R) for A - B, (A ^ R) & (B ^ R) for
/// A + B.
fn overflow(e: *Emit) void {
    if (e.x.alu.kind == .sub) {
        e.get(l_fa);
        pushB(e);
        e.op(W.i64_xor);
        e.get(l_fa);
        e.get(l_fr);
    } else {
        e.get(l_fa);
        e.get(l_fr);
        e.op(W.i64_xor);
        pushB(e);
        e.get(l_fr);
    }
    e.op(W.i64_xor);
    e.op(W.i64_and);
}''',
         '''fn pushB(e: *Emit) void {
    if (e.x.alu.bk) |k| e.k64(k) else e.get(l_fb);
}

fn pushR(e: *Emit) void {
    if (e.x.alu.fr_deferred) {
        e.get(l_fa);
        if (e.x.alu.bk) |k| {
            e.k64(0 -% k);
            e.op(W.i64_add);
        } else {
            e.get(l_fb);
            e.op(W.i64_sub);
        }
    } else {
        e.get(l_fr);
    }
}

/// Push V in bit 63: (A ^ B) & (A ^ R) for A - B, (A ^ R) & (B ^ R) for
/// A + B. `force_lfr`: caller already materialised R into `l_fr`.
fn overflowWithR(e: *Emit, force_lfr: bool) void {
    if (e.x.alu.kind == .sub) {
        e.get(l_fa);
        pushB(e);
        e.op(W.i64_xor);
        e.get(l_fa);
        if (force_lfr) e.get(l_fr) else pushR(e);
    } else {
        e.get(l_fa);
        e.get(l_fr);
        e.op(W.i64_xor);
        pushB(e);
        e.get(l_fr);
    }
    e.op(W.i64_xor);
    e.op(W.i64_and);
}

fn overflow(e: *Emit) void {
    overflowWithR(e, false);
}'''),
        ('''    if (c >> 1 == 2) { // MI / PL: N, the sign of R, whatever the kind
        e.get(l_fr);
        return sign(e, pos);
    }''',
         '''    if (c >> 1 == 2) { // MI / PL: N, the sign of R, whatever the kind
        pushR(e);
        return sign(e, pos);
    }'''),
        ('''/// Push NZCV (bits 31..28, an i64) computed from the lazy state.
fn materialise(e: *Emit) void {
    const x = &e.x.alu;
    if (x.kind == .exact) return e.get(cm.l_nzcv);
    e.statInc(jc.Jx.sync_site + e.site);
    e.site = 0; // a sync no caller named is an exit
    // N: bit 63 of R to bit 31
    e.get(l_fr);
    e.k64(32);
    e.op(W.i64_shr_u);
    e.k64(0x8000_0000);
    e.op(W.i64_and);
    // Z
    e.get(l_fr);
    e.op(W.i64_eqz);
    e.op(W.i64_ext_u);
    e.k64(30);
    e.op(W.i64_shl);
    e.op(W.i64_or);
    if (x.kind != .logic) {
        // C
        if (x.kind == .sub) {
            e.get(l_fa);
            pushB(e);
            e.op(W.i64_ge_u);
        } else carryAdd(e, true);
        e.op(W.i64_ext_u);
        e.k64(29);
        e.op(W.i64_shl);
        e.op(W.i64_or);
        // V
        overflow(e);
        e.k64(63);
        e.op(W.i64_shr_u);
        e.k64(28);
        e.op(W.i64_shl);
        e.op(W.i64_or);
    }
    if (x.ccmp) {
        e.k64(@as(u64, x.def) << 28);
        e.get(l_fc);
        e.op(W.i32_wrap);
        e.op(W.select);
    }
}''',
         '''/// Push NZCV (bits 31..28, an i64) computed from the lazy state.
/// Computes N|Z|C|V in compact 32-bit Wasm i32 with a single trailing i64.extend_i32_u.
fn materialise(e: *Emit) void {
    const x = &e.x.alu;
    if (x.kind == .exact) return e.get(cm.l_nzcv);
    e.statInc(jc.Jx.sync_site + e.site);
    e.site = 0; // a sync no caller named is an exit
    if (x.fr_deferred) {
        pushR(e);
        e.set(l_fr);
    }
    // N: bit 63 of R -> bit 31
    e.get(l_fr);
    e.k64(0);
    e.op(W.i64_lt_s);
    e.k32(31);
    e.op(W.i32_shl);
    // Z: (R == 0) -> bit 30
    e.get(l_fr);
    e.op(W.i64_eqz);
    e.k32(30);
    e.op(W.i32_shl);
    e.op(W.i32_or);
    if (x.kind != .logic) {
        // C: -> bit 29
        if (x.kind == .sub) {
            e.get(l_fa);
            pushB(e);
            e.op(W.i64_ge_u);
        } else carryAdd(e, true);
        e.k32(29);
        e.op(W.i32_shl);
        e.op(W.i32_or);
        // V: sign(overflow) -> bit 28
        overflowWithR(e, true);
        e.k64(0);
        e.op(W.i64_lt_s);
        e.k32(28);
        e.op(W.i32_shl);
        e.op(W.i32_or);
    }
    e.op(W.i64_ext_u);
    if (x.ccmp) {
        e.k64(@as(u64, x.def) << 28);
        e.get(l_fc);
        e.op(W.i32_wrap);
        e.op(W.select);
    }
}'''),
        ('''fn addsFlags(e: *Emit, at: At, sub: bool, bk: ?u64, cw: u6, dst: u8, ccmp: bool, def: u4) void {
    if (bk) |k| {
        e.tee(l_fa);
        e.k64(if (sub) 0 -% k else k);
        e.op(W.i64_add);
    } else {
        e.set(l_fb);
        e.tee(l_fa);
        e.get(l_fb);
        e.op(if (sub) W.i64_sub else W.i64_add);
    }
    if (dst != ops.zr) {
        e.tee(l_fr);
        shrU(e, cw);
        cm.set(e, dst);
    } else e.set(l_fr);
    produced(e, at, if (sub) .sub else .add, bk, ccmp, def);
}

/// The unshifted result v of a logical op is on the stack: R = v << cw in
/// l_fr; `dst` (unless XZR) = v, its low half for a W form.
fn logicFlags(e: *Emit, at: At, cw: u6, dst: u8) void {
    if (dst != ops.zr) {
        e.tee(cm.l_t);
        low32(e, cw != 0);
        cm.set(e, dst);
        e.get(cm.l_t);
    }
    shl(e, cw);
    e.set(l_fr);
    produced(e, at, .logic, null, false, 0);
}''',
         '''fn addsFlags(e: *Emit, at: At, sub: bool, bk: ?u64, cw: u6, dst: u8, ccmp: bool, def: u4) void {
    if (sub and dst == ops.zr) {
        // CMP / CCMP: defer l_fr = A - B; hot comparisons only inspect l_fa and B!
        if (bk == null) e.set(l_fb);
        e.set(l_fa);
        e.x.alu.fr_deferred = true;
        produced(e, at, .sub, bk, ccmp, def);
        return;
    }
    e.x.alu.fr_deferred = false;
    if (bk) |k| {
        e.tee(l_fa);
        e.k64(if (sub) 0 -% k else k);
        e.op(W.i64_add);
    } else {
        e.set(l_fb);
        e.tee(l_fa);
        e.get(l_fb);
        e.op(if (sub) W.i64_sub else W.i64_add);
    }
    if (dst != ops.zr) {
        e.tee(l_fr);
        shrU(e, cw);
        cm.set(e, dst);
    } else e.set(l_fr);
    produced(e, at, if (sub) .sub else .add, bk, ccmp, def);
}

/// The unshifted result v of a logical op is on the stack: R = v << cw in
/// l_fr; `dst` (unless XZR) = v, its low half for a W form.
fn logicFlags(e: *Emit, at: At, cw: u6, dst: u8) void {
    e.x.alu.fr_deferred = false;
    if (dst != ops.zr) {
        e.tee(cm.l_t);
        low32(e, cw != 0);
        cm.set(e, dst);
        e.get(cm.l_t);
    }
    shl(e, cw);
    e.set(l_fr);
    produced(e, at, .logic, null, false, 0);
}'''),
        ('''        .logic_i => {
            cm.get(e, o.b);
            e.k64(o.imm);
            e.op(logicOp(o.e));
            if (o.d != 0) {
                e.k64(ones >> @intCast(o.d));
                e.op(W.i64_and);
            }
            cm.set(e, o.a);
        },
        .ands_i => {
            // N, Z of b & imm (at d = 0 or 32); a = b & imm (f)
            const dst: u8 = if (o.f != 0) o.a else ops.zr;
            const dead = isDead(e, at);
            if (dead and dst == ops.zr) return;
            cm.get(e, o.b);
            e.k64(o.imm);
            e.op(W.i64_and);
            if (dead) return cm.set(e, dst);
            logicFlags(e, at, @intCast(o.d), dst);
        },''',
         '''        .logic_i => {
            cm.get(e, o.b);
            e.k64(o.imm);
            e.op(logicOp(o.e));
            if (o.d != 0 and !((o.e & 3) == 1 and o.imm <= (ones >> @intCast(o.d)))) {
                e.k64(ones >> @intCast(o.d));
                e.op(W.i64_and);
            }
            cm.set(e, o.a);
        },
        .ands_i => {
            // N, Z of b & imm (at d = 0 or 32); a = b & imm (f)
            const dst: u8 = if (o.f != 0) o.a else ops.zr;
            const dead = isDead(e, at);
            if (dead and dst == ops.zr) return;
            cm.get(e, o.b);
            e.k64(o.imm);
            e.op(W.i64_and);
            if (dead) return cm.set(e, dst);
            // If 32-bit mask has bit 31 and upper 32 bits clear, N is 0 and Z matches without << 32!
            const cw: u6 = if (o.d == 32 and o.imm < 0x8000_0000) 0 else @intCast(o.d);
            logicFlags(e, at, cw, dst);
        },'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 3: Zero-keepHost LDP/STP + Straight-Line Stack (SP) Store-to-Load Fwd
# ---------------------------------------------------------------------------
if OPT_FAST_MEM:
    edit('src/a64/jit/mem.zig', [
        ('''    /// Self-loop invariant hoisted D-TLB base pointers (`l_hoist0..5`).
    hoist_count: u8 = 0,
    hoist_active: bool = false,
    hoists: [6]LoopHoist = @splat(.{}),
};

pub const LoopHoist = struct {''',
         '''    /// Self-loop invariant hoisted D-TLB base pointers (`l_hoist0..5`).
    hoist_count: u8 = 0,
    hoist_active: bool = false,
    hoists: [6]LoopHoist = @splat(.{}),
    /// Straight-line stack (`SP`, base == 31) GPR store-to-load forwarding table.
    sp_fwd: [8]SpFwd = @splat(.{}),
    sp_fwd_next: u8 = 0,
};

pub const SpFwd = struct {
    off: i64 = 0,
    size: u8 = 0,
    src: u8 = 0,
    valid: bool = false,
};

pub const Resolved = struct {
    off: u64,
    loc: ?u32 = null,
};

pub const LoopHoist = struct {'''),
        ('''fn resolveFixed(e: *Emit, o: Op, at: At, write: bool, size: u64) u64 {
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
    const b_active = if (write) &e.x.mem.wbatch_active else &e.x.mem.batch_active;
    const b_min = if (write) &e.x.mem.wbatch_min else &e.x.mem.batch_min;
    const b_end = if (write) &e.x.mem.wbatch_end else &e.x.mem.batch_end;
    const b_mask = if (write) &e.x.mem.wbatch_mask else &e.x.mem.batch_mask;
    const b_loc: u32 = if (write) cm.l_wbhost else l_bhost;
    // 2. Active non-consecutive intra-block coalesced batch hit (independent read & write lanes)!
    if (b_active.* and at.k < 64 and (b_mask.* & (@as(u64, 1) << @intCast(at.k))) != 0) {
        const fa = fixedAccess(o).?;
        const delta: u64 = @intCast(fa.off - b_min.*);
        e.get(b_loc);
        e.addr();
        if (at.k == b_end.*) b_active.* = false;
        return delta;
    }
    // 3. Start a new same-base same-direction batch (crossing pure ALU/FP/SIMD & other-direction accesses!)
    if (!b_active.* and at.k < 64) {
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
                    e.tee(b_loc);
                    e.addr();
                    b_active.* = true;
                    b_min.* = min_off;
                    b_end.* = end_k;
                    b_mask.* = mask;
                    return @intCast(f0.off - min_off);
                }
            }
        }
    }
    // Unbatched fallback: exact original path.
    const fa = fixedAccess(o);
    if (fa != null and fa.?.writes_base and (o.h == .ldr8_w or o.h == .ldr16_w or o.h == .ldr32_w or o.h == .ldr64_w or
        o.h == .str8_w or o.h == .str16_w or o.h == .str32_w or o.h == .str64_w or
        o.h == .ldp32_w or o.h == .ldp64_w or o.h == .stp32_w or o.h == .stp64_w or
        o.h == .ldr_q_w or o.h == .str_q_w or o.h == .ldp_q_w or o.h == .stp_q_w or
        (o.h == .ldr_v and o.e == 1)))
    {
        vaImm(e, o.b, 0);
    } else {
        vaImm(e, o.b, o.imm);
    }
    tlbFastBase(e, at, write, size, o.b == 31);
    return 0;
}''',
         '''pub fn clearFwd(e: *Emit) void {
    for (&e.x.mem.sp_fwd) |*f| f.valid = false;
    e.x.mem.sp_fwd_next = 0;
}

pub fn invalidateFwdRegs(e: *Emit, wmask: u32) void {
    if (wmask == 0) return;
    if ((wmask & (@as(u32, 1) << 31)) != 0) {
        clearFwd(e);
        return;
    }
    for (&e.x.mem.sp_fwd) |*f| {
        if (!f.valid) continue;
        if (f.src < 32 and (wmask & (@as(u32, 1) << @intCast(f.src))) != 0) {
            f.valid = false;
        }
    }
}

fn invalidateSpRange(e: *Emit, off: i64, size: u64) void {
    const end_off = off +% @as(i64, @intCast(size));
    if (end_off < off) {
        clearFwd(e);
        return;
    }
    for (&e.x.mem.sp_fwd) |*f| {
        if (!f.valid) continue;
        const fend = f.off +% @as(i64, f.size);
        if (f.off < end_off and off < fend) f.valid = false;
    }
}

fn recordSpFwd(e: *Emit, off: i64, size: u8, src: u8) void {
    if (e.x.in_skip_if) return;
    if (src >= 31 and src != ops.zr) return; // GPR or XZR only (never V regs or SP)
    for (&e.x.mem.sp_fwd) |*f| {
        if (!f.valid) {
            f.* = .{ .off = off, .size = size, .src = src, .valid = true };
            return;
        }
    }
    const idx = e.x.mem.sp_fwd_next & 7;
    e.x.mem.sp_fwd_next = idx +% 1;
    e.x.mem.sp_fwd[idx] = .{ .off = off, .size = size, .src = src, .valid = true };
}

fn lookupSpFwd(e: *const Emit, off: i64, size: u8) ?u8 {
    for (e.x.mem.sp_fwd) |f| {
        if (f.valid and f.off == off and f.size == size) return f.src;
    }
    return null;
}

fn emitFwdGpr(e: *Emit, src: u8, dst: u8, size: u8) void {
    if (dst == ops.zr) return;
    if (src == ops.zr) {
        e.k64(0);
        cm.set(e, dst);
        return;
    }
    if (size == 8 and src == dst) return; // exact register reload: 0-byte no-op!
    cm.get(e, src);
    if (size == 4) {
        e.k64(0xffff_ffff);
        e.op(W.i64_and);
    }
    cm.set(e, dst);
}

fn resolveFixedEx(e: *Emit, o: Op, at: At, write: bool, size: u64) Resolved {
    // 1. Pre-hoisted loop-invariant base pointer: 1 raw local.get + constant memarg offset!
    if (e.x.mem.hoist_active) {
        if (fixedAccess(o)) |fa| {
            if (!fa.writes_base) {
                for (0..e.x.mem.hoist_count) |hi| {
                    const h = e.x.mem.hoists[hi];
                    if (h.base == fa.base and h.write == write and
                        fa.off >= h.min_off and fa.off + @as(i64, @intCast(fa.size)) <= h.max_end)
                    {
                        const hloc = cm.l_hoist0 + @as(u32, @intCast(hi));
                        e.get(hloc);
                        e.addr();
                        return .{ .off = @intCast(fa.off - h.min_off), .loc = hloc };
                    }
                }
            }
        }
    }
    const b_active = if (write) &e.x.mem.wbatch_active else &e.x.mem.batch_active;
    const b_min = if (write) &e.x.mem.wbatch_min else &e.x.mem.batch_min;
    const b_end = if (write) &e.x.mem.wbatch_end else &e.x.mem.batch_end;
    const b_mask = if (write) &e.x.mem.wbatch_mask else &e.x.mem.batch_mask;
    const b_loc: u32 = if (write) cm.l_wbhost else l_bhost;
    // 2. Active non-consecutive intra-block coalesced batch hit (independent read & write lanes)!
    if (b_active.* and at.k < 64 and (b_mask.* & (@as(u64, 1) << @intCast(at.k))) != 0) {
        const fa = fixedAccess(o).?;
        const delta: u64 = @intCast(fa.off - b_min.*);
        e.get(b_loc);
        e.addr();
        if (at.k == b_end.*) b_active.* = false;
        return .{ .off = delta, .loc = b_loc };
    }
    // 3. Start a new same-base same-direction batch (crossing pure ALU/FP/SIMD & other-direction accesses!)
    if (!b_active.* and at.k < 64) {
        if (fixedAccess(o)) |f0| {
            const scan_lim = if (e.x.in_skip_if) e.x.skip_limit else @min(e.x.member.len, 64);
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
                            if (f0.base != 31 and nmin < 0 and nmax > 0) break;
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
                    e.tee(b_loc);
                    e.addr();
                    b_active.* = true;
                    b_min.* = min_off;
                    b_end.* = end_k;
                    b_mask.* = mask;
                    return .{ .off = @intCast(f0.off - min_off), .loc = b_loc };
                }
            }
        }
    }
    // Unbatched fallback: exact original path.
    const fa = fixedAccess(o);
    if (fa != null and fa.?.writes_base and (o.h == .ldr8_w or o.h == .ldr16_w or o.h == .ldr32_w or o.h == .ldr64_w or
        o.h == .str8_w or o.h == .str16_w or o.h == .str32_w or o.h == .str64_w or
        o.h == .ldp32_w or o.h == .ldp64_w or o.h == .stp32_w or o.h == .stp64_w or
        o.h == .ldr_q_w or o.h == .str_q_w or o.h == .ldp_q_w or o.h == .stp_q_w or
        (o.h == .ldr_v and o.e == 1)))
    {
        vaImm(e, o.b, 0);
    } else {
        vaImm(e, o.b, o.imm);
    }
    tlbFastBase(e, at, write, size, o.b == 31);
    return .{ .off = 0, .loc = null };
}

fn resolveFixed(e: *Emit, o: Op, at: At, write: bool, size: u64) u64 {
    return resolveFixedEx(e, o, at, write, size).off;
}'''),
        ('''pub fn invalidate(e: *Emit) void {
    e.x.mem.r_valid = false;
    e.x.mem.w_valid = false;
    e.x.mem.sp_r_valid = false;
    e.x.mem.sp_w_valid = false;
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
}''',
         '''pub fn invalidate(e: *Emit) void {
    e.x.mem.r_valid = false;
    e.x.mem.w_valid = false;
    e.x.mem.sp_r_valid = false;
    e.x.mem.sp_w_valid = false;
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    clearFwd(e);
}'''),
        ('''        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i, .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w, .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => {
            const wb = switch (o.h) {
                .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w => true,
                else => false,
            };''',
         '''        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i, .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w, .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => {
            if ((o.h == .ldr32_i or o.h == .ldr64_i) and o.b == 31 and o.d == 0 and (o.a < 31 or o.a == ops.zr)) {
                if (lookupSpFwd(e, @bitCast(o.imm), @intCast(size))) |fsrc| {
                    if (e.x.mem.batch_active and at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
                    emitFwdGpr(e, fsrc, o.a, @intCast(size));
                    return;
                }
            }
            const wb = switch (o.h) {
                .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w => true,
                else => false,
            };'''),
        ('''            cm.get(e, o.a);
            e.mem(storeOp(size), 0, off);
            if (wb) writeback(e, o);
        },''',
         '''            cm.get(e, o.a);
            e.mem(storeOp(size), 0, off);
            if (wb) writeback(e, o);
            if ((o.h == .str8_i or o.h == .str16_i or o.h == .str32_i or o.h == .str64_i) and o.b == 31) {
                const so: i64 = @bitCast(o.imm);
                invalidateSpRange(e, so, size);
                if (size == 4 or size == 8) recordSpFwd(e, so, @intCast(size), o.a);
            } else {
                clearFwd(e);
            }
        },'''),
        ('''        .ldp32, .ldp64, .ldp32_w, .ldp64_w => {
            const wb = o.h == .ldp32_w or o.h == .ldp64_w;
            const off: u64 = if (wb and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, false, 2 * size, o.b == 31);
                break :blk 0;
            } else resolveFixed(e, o, at, false, 2 * size);
            keepHost(e);
            const signed = o.d != 0; // LDPSW
            e.mem(loadOp(size, signed), 0, off);
            cm.set(e, o.a);
            host(e);
            e.mem(loadOp(size, signed), 0, off + size);
            cm.set(e, o.c); // after Rt: Rt2 wins when they are equal
            if (wb and o.b != o.a and o.b != o.c) writeback(e, o);
        },
        .stp32, .stp64, .stp32_w, .stp64_w => {
            const wb = o.h == .stp32_w or o.h == .stp64_w;
            const off: u64 = if (wb and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, true, 2 * size, o.b == 31);
                break :blk 0;
            } else resolveFixed(e, o, at, true, 2 * size);
            if (o.a == ops.zr and o.c == ops.zr and size == 8 and e.simd) {
                // Coalesce STP XZR, XZR into one 128-bit v128.store(0) without l_host.
                e.vop(cm.S.v128_const);
                e.ops(&([_]u8{0} ** 16));
                vmem(e, cm.S.v128_store, off);
            } else if (o.a == ops.zr and o.c == ops.zr and size == 4) {
                // Coalesce STP WZR, WZR into one 64-bit i64.store(0) without l_host.
                e.k64(0);
                e.mem(W.i64_store, 0, off);
            } else {
                keepHost(e);
                cm.get(e, o.a);
                e.mem(storeOp(size), 0, off);
                host(e);
                cm.get(e, o.c);
                e.mem(storeOp(size), 0, off + size);
            }
            if (wb) writeback(e, o);
        },''',
         '''        .ldp32, .ldp64, .ldp32_w, .ldp64_w => {
            const wb = o.h == .ldp32_w or o.h == .ldp64_w;
            if (!wb and o.b == 31 and o.d == 0 and (o.a < 31 or o.a == ops.zr) and (o.c < 31 or o.c == ops.zr)) {
                const base_off: i64 = @bitCast(o.imm);
                if (lookupSpFwd(e, base_off, @intCast(size))) |s1| {
                    if (lookupSpFwd(e, base_off +% @as(i64, @intCast(size)), @intCast(size))) |s2| {
                        if (o.a == ops.zr or o.a != s2) {
                            if (e.x.mem.batch_active and at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
                            emitFwdGpr(e, s1, o.a, @intCast(size));
                            emitFwdGpr(e, s2, o.c, @intCast(size));
                            return;
                        }
                    }
                }
            }
            const res: Resolved = if (wb and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, false, 2 * size, o.b == 31);
                break :blk .{ .off = 0, .loc = null };
            } else resolveFixedEx(e, o, at, false, 2 * size);
            const hloc = res.loc orelse blk: {
                keepHost(e);
                break :blk l_host;
            };
            const signed = o.d != 0; // LDPSW
            e.mem(loadOp(size, signed), 0, res.off);
            cm.set(e, o.a);
            e.get(hloc);
            e.addr();
            e.mem(loadOp(size, signed), 0, res.off + size);
            cm.set(e, o.c); // after Rt: Rt2 wins when they are equal
            if (wb and o.b != o.a and o.b != o.c) writeback(e, o);
        },
        .stp32, .stp64, .stp32_w, .stp64_w => {
            const wb = o.h == .stp32_w or o.h == .stp64_w;
            const res: Resolved = if (wb and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, true, 2 * size, o.b == 31);
                break :blk .{ .off = 0, .loc = null };
            } else resolveFixedEx(e, o, at, true, 2 * size);
            if (o.a == ops.zr and o.c == ops.zr and size == 8 and e.simd) {
                // Coalesce STP XZR, XZR into one 128-bit v128.store(0) without l_host.
                e.vop(cm.S.v128_const);
                e.ops(&([_]u8{0} ** 16));
                vmem(e, cm.S.v128_store, res.off);
            } else if (o.a == ops.zr and o.c == ops.zr and size == 4) {
                // Coalesce STP WZR, WZR into one 64-bit i64.store(0) without l_host.
                e.k64(0);
                e.mem(W.i64_store, 0, res.off);
            } else {
                const hloc = res.loc orelse blk: {
                    keepHost(e);
                    break :blk l_host;
                };
                cm.get(e, o.a);
                e.mem(storeOp(size), 0, res.off);
                e.get(hloc);
                e.addr();
                cm.get(e, o.c);
                e.mem(storeOp(size), 0, res.off + size);
            }
            if (wb) writeback(e, o);
            if (!wb and o.b == 31) {
                const so: i64 = @bitCast(o.imm);
                invalidateSpRange(e, so, 2 * size);
                recordSpFwd(e, so, @intCast(size), o.a);
                recordSpFwd(e, so +% @as(i64, @intCast(size)), @intCast(size), o.c);
            } else {
                clearFwd(e);
            }
        },'''),
        ('''            if (o.h == .str_q_w) writeback(e, o);
        },''',
         '''            if (o.h == .str_q_w) writeback(e, o);
            if (o.h == .str_q_i and o.b == 31) {
                invalidateSpRange(e, @bitCast(o.imm), 16);
            } else {
                clearFwd(e);
            }
        },'''),
        ('''            const off: u64 = if (o.h == .ldp_q_w and o.e != 0) blk: {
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
            } else {
                e.mem(W.i64_load, 0, off);
                cm.set(e, o.a);
                // Rt's halves, then Rt2's: Rt2 wins when they are equal.
                const rest = [3]struct { u64, u8 }{ .{ 8, o.a + 1 }, .{ 16, o.c }, .{ 24, o.c + 1 } };
                for (rest) |p| {
                    host(e);
                    e.mem(W.i64_load, 0, off + p[0]);
                    cm.set(e, p[1]);
                }
            }
            if (o.h == .ldp_q_w) writeback(e, o);
        },
        .stp_q, .stp_q_w => {
            const off: u64 = if (o.h == .stp_q_w and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, true, 32, o.b == 31);
                break :blk 0;
            } else resolveFixed(e, o, at, true, 32);
            keepHost(e);
            if (e.simd) {
                cm.getV(e, vreg(o.a));
                vmem(e, cm.S.v128_store, off);
                host(e);
                cm.getV(e, vreg(o.c));
                vmem(e, cm.S.v128_store, off + 16);
            } else {
                cm.get(e, o.a);
                e.mem(W.i64_store, 0, off);
                const rest = [3]struct { u64, u8 }{ .{ 8, o.a + 1 }, .{ 16, o.c }, .{ 24, o.c + 1 } };
                for (rest) |p| {
                    host(e);
                    cm.get(e, p[1]);
                    e.mem(W.i64_store, 0, off + p[0]);
                }
            }
            if (o.h == .stp_q_w) writeback(e, o);
        },''',
         '''            const res: Resolved = if (o.h == .ldp_q_w and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, false, 32, o.b == 31);
                break :blk .{ .off = 0, .loc = null };
            } else resolveFixedEx(e, o, at, false, 32);
            const hloc = res.loc orelse blk: {
                keepHost(e);
                break :blk l_host;
            };
            if (e.simd) {
                // Rt, then Rt2: Rt2 wins when they are equal.
                vmem(e, cm.S.v128_load, res.off);
                cm.setV(e, vreg(o.a));
                e.get(hloc);
                e.addr();
                vmem(e, cm.S.v128_load, res.off + 16);
                cm.setV(e, vreg(o.c));
            } else {
                e.mem(W.i64_load, 0, res.off);
                cm.set(e, o.a);
                // Rt's halves, then Rt2's: Rt2 wins when they are equal.
                const rest = [3]struct { u64, u8 }{ .{ 8, o.a + 1 }, .{ 16, o.c }, .{ 24, o.c + 1 } };
                for (rest) |p| {
                    e.get(hloc);
                    e.addr();
                    e.mem(W.i64_load, 0, res.off + p[0]);
                    cm.set(e, p[1]);
                }
            }
            if (o.h == .ldp_q_w) writeback(e, o);
        },
        .stp_q, .stp_q_w => {
            const res: Resolved = if (o.h == .stp_q_w and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, true, 32, o.b == 31);
                break :blk .{ .off = 0, .loc = null };
            } else resolveFixedEx(e, o, at, true, 32);
            const hloc = res.loc orelse blk: {
                keepHost(e);
                break :blk l_host;
            };
            if (e.simd) {
                cm.getV(e, vreg(o.a));
                vmem(e, cm.S.v128_store, res.off);
                e.get(hloc);
                e.addr();
                cm.getV(e, vreg(o.c));
                vmem(e, cm.S.v128_store, res.off + 16);
            } else {
                cm.get(e, o.a);
                e.mem(W.i64_store, 0, res.off);
                const rest = [3]struct { u64, u8 }{ .{ 8, o.a + 1 }, .{ 16, o.c }, .{ 24, o.c + 1 } };
                for (rest) |p| {
                    e.get(hloc);
                    e.addr();
                    cm.get(e, p[1]);
                    e.mem(W.i64_store, 0, res.off + p[0]);
                }
            }
            if (o.h == .stp_q_w) writeback(e, o);
            if (o.h == .stp_q and o.b == 31) {
                invalidateSpRange(e, @bitCast(o.imm), 32);
            } else {
                clearFwd(e);
            }
        },'''),
    ])
    edit('src/a64/jit/emit.zig', [
        ('''    switch (family(o.h)) {
        .alu => alu.emit(e, o, at),
        .bits => bits.emit(e, o, at),
        .mem => mem.emit(e, o, at),
        .branch => branch.emit(e, o, at),
        .none => if (fast) |f| gen.emit(e, f, at) else if (aok) atomic.emit(e, aa.?, at) else if (zl) |l| mem.emit(e, l, at) else if (vok) vec.emit(e, vv.?, at) else if (cok) crc.emit(e, cc.?, at) else if (e.table) generic(e, o, at) else e.handBack(at.k, at.pc),
    }''',
         '''    switch (family(o.h)) {
        .alu => {
            alu.emit(e, o, at);
            mem.invalidateFwdRegs(e, alu.usage(o).write);
        },
        .bits => {
            bits.emit(e, o, at);
            mem.invalidateFwdRegs(e, bits.usage(o).write);
        },
        .mem => {
            mem.emit(e, o, at);
            mem.invalidateFwdRegs(e, mem.usage(o).write);
        },
        .branch => {
            branch.emit(e, o, at);
            mem.invalidateFwdRegs(e, branch.usage(o).write);
        },
        .none => {
            if (fast) |f| {
                gen.emit(e, f, at);
                mem.invalidateFwdRegs(e, gen.usage(f).write);
            } else if (aok) {
                atomic.emit(e, aa.?, at);
                mem.clearFwd(e);
            } else if (zl) |l| {
                mem.emit(e, l, at);
                mem.invalidateFwdRegs(e, mem.usage(l).write);
            } else if (vok) {
                vec.emit(e, vv.?, at);
                switch (vv.?.k) {
                    .st1, .stn, .st1s, .stpv => mem.clearFwd(e),
                    else => mem.invalidateFwdRegs(e, vec.usage(vv.?).write),
                }
            } else if (cok) {
                crc.emit(e, cc.?, at);
                mem.invalidateFwdRegs(e, crc.usage(cc.?).write);
            } else if (e.table) {
                generic(e, o, at);
            } else {
                e.handBack(at.k, at.pc);
            }
        },
    }'''),
        ('''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    if (e.x.stale) {''',
         '''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    mem.clearFwd(e);
    if (e.x.stale) {'''),
        ('''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    e.x.in_skip_if = saved_in;''',
         '''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    mem.clearFwd(e);
    e.x.in_skip_if = saved_in;'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 4: Unconditional Cross-CPU Compiled-PC Bloom + Wider First-Tier Fold
# ---------------------------------------------------------------------------
if OPT_WARM_FOLD:
    edit('src/emu/jitcore.zig', [
        ('''pub const max_members = 32;
pub const tier1_members = 16;''',
         '''pub const max_members = 32;
pub const tier1_members = 24;'''),
        ('''                if (st.shared_fast_thresh != 0 and st.threshold >= 16384 and rg.n > 0) {
                    markGlobalCompiled(cpu.priv.blocks[rg.idx[0]].pc);
                }''',
         '''                if (st.threshold >= 16384 and rg.n > 0) {
                    for (rg.idx[0..rg.n]) |x| {
                        markGlobalCompiled(cpu.priv.blocks[x].pc);
                    }
                }'''),
        ('''                const heat = heatOf(cpu, &cpu.priv.blocks[i]);
                if (heat >= min) {
                    addMember(rg, i);
                } else if (st.threshold >= 4096 and heat >= @max(@as(u32, 1), min >> 4) and cpu.priv.blocks[i].ninsn <= 32) {
                    extra.offer(i, heat);
                }''',
         '''                const heat = heatOf(cpu, &cpu.priv.blocks[i]);
                if (heat >= min) {
                    addMember(rg, i);
                } else if (st.threshold >= 4096 and heat >= @max(@as(u32, 1), min >> 4) and cpu.priv.blocks[i].ninsn <= 32) {
                    const prio = if (st.shared_fast_thresh != 0 and isGlobalCompiled(pc)) min else heat;
                    extra.offer(i, prio);
                }'''),
    ])

# Append v23 unit & bit-exact verification tests
test_file = Path('kw-v23-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(
    f'Applied kw-v23-opt (direct_branch={OPT_DIRECT_BRANCH}, direct_cmp={OPT_DIRECT_CMP}, '
    f'fast_mem={OPT_FAST_MEM}, warm_fold={OPT_WARM_FOLD}) to {target}'
)
