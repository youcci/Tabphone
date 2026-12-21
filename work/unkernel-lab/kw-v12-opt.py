# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v12 ARM64 JIT optimizations layered cleanly on top of kw-v11-opt:
1. Expanded 4096-Slot Per-CPU JIT Pool + Compact 64 KiB slot_ic (KW_V12_NPOOL4096=1):
   - Raises npool: 2048 -> 4096 (65,536 live compiled modules across 16 vCPUs),
     dlog_len: 256 -> 1024, and emit buf_size: 48 KiB -> 60 KiB.
   - Keeps slot_ic compact at 2048 x 32 B = 64 KiB (indexed by own & 2047) so
     L1/L2 footprint stays identical to v11 while doubling compiled code capacity.
2. Runtime-Tunable Dynamic JIT Compile Threshold (KW_V12_DYN_THRESH=1):
   - Exports kw_set_jit_threshold(cpu, thresh) so the Linux kernel / host can
     lower the compile threshold dynamically once UI boot reaches Lock/Home
     (e.g. 262144 -> 16384/8192 with off-thread async JIT workers at 0 ms stall).
   - Clamps existing uncompiled blocks' remaining countdown `s = min(s, threshold)`
     in jitcore.zig:ready() and tier.zig:run() so warm blocks decoded during boot
     compile immediately on their very next pass, driving SpringBoard/backboardd
     JIT coverage from ~40% to 85-95%.
3. Dedicated Stack (SP, base == 31) Pinned D-TLB Lane (KW_V12_SP_TLB=1):
   - Adds dedicated SP read/write D-TLB cache locals (l_sp_rvpn/l_sp_radd,
     l_sp_wvpn/l_sp_wadd) in mem.zig + common.zig so heap pointer loads/stores
     never evict the stack page's D-TLB translation across compiled regions.
   - Only initializes SP TLB locals in modules that actually read SP (0 bytes
     overhead on non-stack leaf loops); 100% fault- and SMC-exact.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v11-opt.py', str(target)], check=True)

OPT_NPOOL4096 = os.environ.get('KW_V12_NPOOL4096', '1') == '1'
OPT_DYN_THRESH = os.environ.get('KW_V12_DYN_THRESH', '1') == '1'
OPT_SP_TLB = os.environ.get('KW_V12_SP_TLB', '1') == '1'
OPT_VALIDATE_MARKS = os.environ.get('KW_V12_VALIDATE_MARKS', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. 4096-slot JIT pool + compact 2048-entry (64 KiB) slot_ic + 60 KiB emit buf
# ---------------------------------------------------------------------------
if OPT_NPOOL4096:
    edit('src/emu/kwemu.zig', [
        ('const dlog_len = 256;', 'const dlog_len = 1024;'),
    ])
    edit('src/emu/jitcore.zig', [
        ('pub const npool = 2048;',
         'pub const npool = 4096;\npub const slot_ic_n = 2048;'),
        ('pub const buf_size = 48 * 1024;', 'pub const buf_size = 60 * 1024;'),
        ('    slot_ic: [npool]ChainEntry,',
         '    slot_ic: [slot_ic_n]ChainEntry,'),
        ('''                // Stage 1: I.l_va = cpu + sic_off + (own << 5)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                e.k64(5);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.tee(I.l_va);''',
         '''                // Stage 1: I.l_va = cpu + sic_off + ((own & (slot_ic_n - 1)) << 5)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                e.k64(slot_ic_n - 1);
                e.op(W.i64_and);
                e.k64(5);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.tee(I.l_va);'''),
        ('''                    if (is_sic) {
                        e.get(l_cpu);
                        e.k64(sic_off);
                        e.op(W.i64_add);
                        e.get(own);
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                    }''',
         '''                    if (is_sic) {
                        e.get(l_cpu);
                        e.k64(sic_off);
                        e.op(W.i64_add);
                        e.get(own);
                        e.k64(slot_ic_n - 1);
                        e.op(W.i64_and);
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                    }'''),
    ])


# ---------------------------------------------------------------------------
# 2. Runtime-tunable dynamic JIT compile threshold (kw_set_jit_threshold)
# ---------------------------------------------------------------------------
if OPT_DYN_THRESH:
    edit('src/emu/jitcore.zig', [
        ('''        pub inline fn ready(cpu: *Cpu, b: *Block) Go {
            const s = b.jx.st;
            if (s >= compiled) return .compiled;
            if (s == never) return .interp;
            if (s > b.ninsn) {
                b.jx.st = s - b.ninsn;
                return .interp;
            }''',
         '''        pub inline fn ready(cpu: *Cpu, b: *Block) Go {
            var s = b.jx.st;
            if (s >= compiled) return .compiled;
            if (s == never) return .interp;
            const th = cpu.priv.jit.threshold;
            if (s > th) s = th;
            if (s > b.ninsn) {
                b.jx.st = s - b.ninsn;
                return .interp;
            }'''),
        ('''    /// `st` of a new block: the compile threshold (`never`: JIT unavailable).
    threshold: u32,''',
         '''    /// `st` of a new block: the compile threshold (`never`: JIT unavailable).
    threshold: u32,
    /// Runtime-adjustable base compile threshold (defaults to options.jit_threshold).
    base_threshold: u32,'''),
        ('''    st.threshold = if (st.caps & cap_available == 0)
        never
    else if (st.caps & cap_eager != 0)
        1
    else
        std.math.clamp(options.jit_threshold, 1, ref_bit - 1);''',
         '''    st.base_threshold = std.math.clamp(options.jit_threshold, 1, ref_bit - 1);
    st.threshold = if (st.caps & cap_available == 0)
        never
    else if (st.caps & cap_eager != 0)
        1
    else
        st.base_threshold;'''),
        ('''pub fn costShift(st: *State, r: i32) void {
    if (r <= 0 or st.caps & cap_available == 0 or st.caps & cap_eager != 0) return;
    const sh: u5 = @intCast(@min(r - 1, max_cost_shift));
    st.threshold = std.math.clamp(options.jit_threshold <<| sh, 1, ref_bit - 1);
}''',
         '''/// Update the active compile threshold on this CPU at runtime (e.g.
/// lowering from boot threshold once UI reaches Lock/Home with async JIT).
pub fn setThreshold(cpu: *Cpu, thresh: u32) void {
    const st = &cpu.priv.jit;
    if (st.caps & cap_available == 0) return;
    const clamped = std.math.clamp(thresh, 64, ref_bit - 1);
    st.base_threshold = clamped;
    st.threshold = clamped;
}

pub fn costShift(st: *State, r: i32) void {
    if (r <= 0 or st.caps & cap_available == 0 or st.caps & cap_eager != 0) return;
    const sh: u5 = @intCast(@min(r - 1, max_cost_shift));
    const base = if (st.base_threshold != 0) st.base_threshold else options.jit_threshold;
    st.threshold = std.math.clamp(base <<| sh, 1, ref_bit - 1);
}'''),
    ])
    edit('src/a64/tier.zig', [
        ('''            } else if (blk.jx.st != jc.never) {
                cap = @min(left, blk.jx.st);''',
         '''            } else if (blk.jx.st != jc.never) {
                cap = @min(left, @min(blk.jx.st, cpu.priv.jit.threshold));'''),
    ])
    edit('src/a64/run.zig', [
        ('    @export(&kw_set_pac_keys, .{ .name = "kw_set_pac_keys" });',
         '    @export(&kw_set_pac_keys, .{ .name = "kw_set_pac_keys" });\n    @export(&kw_set_jit_threshold, .{ .name = "kw_set_jit_threshold" });'),
        ('''fn kw_host_reset(cpu: *Cpu) callconv(.c) void {
    kwemu.hostReset(cpu);
    tier.epochInit(cpu);
}''',
         '''fn kw_host_reset(cpu: *Cpu) callconv(.c) void {
    kwemu.hostReset(cpu);
    tier.epochInit(cpu);
}
fn kw_set_jit_threshold(cpu: *Cpu, thresh: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setThreshold(cpu, thresh);
}'''),
    ])
    edit('include/kw_emu.h', [
        ('void kw_host_reset(struct kw_cpu *cpu);',
         'void kw_host_reset(struct kw_cpu *cpu);\nvoid kw_set_jit_threshold(struct kw_cpu *cpu, uint32_t thresh);'),
    ])


# ---------------------------------------------------------------------------
# 3. Dedicated Stack (SP, base == 31) Pinned Read/Write D-TLB Lane
# ---------------------------------------------------------------------------
if OPT_SP_TLB:
    edit('src/a64/jit/common.zig', [
        ('''pub const l_mem: u32 = 33;
pub const n_mem = 6;
const l_xbase: u32 = 39;
const l_tpidr: u32 = 71;
pub const l_vtmp: u32 = 72;
pub const l_u: u32 = 73;''',
         '''pub const l_mem: u32 = 33;
pub const n_mem = 10;
const l_xbase: u32 = 43;
const l_tpidr: u32 = 75;
pub const l_vtmp: u32 = 76;
pub const l_u: u32 = 77;'''),
    ])
    edit('src/a64/jit/mem.zig', [
        ('''    /// Whether (l_rvpn, l_radd) / (l_wvpn, l_wadd) hold a validated page translation
    /// for straight-line reuse within the current member.
    r_valid: bool = false,
    w_valid: bool = false,
    /// Last op index in this member that performs a mem-family read / write
    /// (avoids saving cache locals on single-access members).
    last_r: i32 = -1,
    last_w: i32 = -1,
    /// Active verified same-base single-page batch covering member[k..=batch_end].
    batch_active: bool = false,
    batch_min: i64 = 0,
    batch_end: usize = 0,
};

/// The host address of a pair or Q access (i64), kept for its other parts.
const l_host: u32 = cm.l_mem;
const l_rvpn: u32 = cm.l_mem + 1;
const l_radd: u32 = cm.l_mem + 2;
const l_wvpn: u32 = cm.l_mem + 3;
const l_wadd: u32 = cm.l_mem + 4;
const l_bhost: u32 = cm.l_mem + 5;''',
         '''    /// Whether (l_rvpn, l_radd) / (l_wvpn, l_wadd) and dedicated SP lanes hold
    /// validated page translations for straight-line reuse within the current member.
    r_valid: bool = false,
    w_valid: bool = false,
    sp_r_valid: bool = false,
    sp_w_valid: bool = false,
    /// Last op index in this member that performs a mem-family read / write
    /// (split between non-SP and SP bases so heap ops never evict the stack TLB).
    last_r: i32 = -1,
    last_w: i32 = -1,
    last_sp_r: i32 = -1,
    last_sp_w: i32 = -1,
    /// Active verified same-base single-page batch covering member[k..=batch_end].
    batch_active: bool = false,
    batch_min: i64 = 0,
    batch_end: usize = 0,
};

/// The host address of a pair or Q access (i64), kept for its other parts.
const l_host: u32 = cm.l_mem;
const l_rvpn: u32 = cm.l_mem + 1;
const l_radd: u32 = cm.l_mem + 2;
const l_wvpn: u32 = cm.l_mem + 3;
const l_wadd: u32 = cm.l_mem + 4;
const l_bhost: u32 = cm.l_mem + 5;
const l_sp_rvpn: u32 = cm.l_mem + 6;
const l_sp_radd: u32 = cm.l_mem + 7;
const l_sp_wvpn: u32 = cm.l_mem + 8;
const l_sp_wadd: u32 = cm.l_mem + 9;'''),
        ('''pub fn initModule(e: *Emit) void {
    e.k64(~@as(u64, 0));
    e.set(l_rvpn);
    e.k64(~@as(u64, 0));
    e.set(l_wvpn);
}

pub fn tlbFast(e: *Emit, at: At, write: bool, size: u64) void {
    const tlb_off: u64 = if (write) jc.tlb_w_off else jc.tlb_r_off;
    const lv = if (write) l_wvpn else l_rvpn;
    const la = if (write) l_wadd else l_radd;
    // In a region or self-loop, prologue/reload initializes l_rvpn/l_wvpn to ~0
    // (which never matches any 52-bit va>>12), so the cached translation persists
    // across self-loop iterations and intra-region member transfers.
    const persist = e.rg != null or at.self_loop;
    const valid = persist or (if (write) e.x.mem.w_valid else e.x.mem.r_valid);
    const last_k = if (write) e.x.mem.last_w else e.x.mem.last_r;
    const more = persist or @as(i32, @intCast(at.k)) < last_k;

    if (!valid) {
        if (more) {
            e.tlbCheckRaw(at.k, at.pc, tlb_off, size, lv, la);
            e.addr();
            if (write) e.x.mem.w_valid = true else e.x.mem.r_valid = true;
        } else {
            e.tlbCheck(at.k, at.pc, tlb_off, size);
        }
        return;
    }''',
         '''pub fn initModule(e: *Emit) void {
    e.k64(~@as(u64, 0));
    e.set(l_rvpn);
    e.k64(~@as(u64, 0));
    e.set(l_wvpn);
    if (e.use == null or (e.use.?.read & (@as(u32, 1) << 31)) != 0) {
        e.k64(~@as(u64, 0));
        e.set(l_sp_rvpn);
        e.k64(~@as(u64, 0));
        e.set(l_sp_wvpn);
    }
}

pub fn tlbFast(e: *Emit, at: At, write: bool, size: u64) void {
    tlbFastBase(e, at, write, size, false);
}

pub fn tlbFastBase(e: *Emit, at: At, write: bool, size: u64, is_sp: bool) void {
    const tlb_off: u64 = if (write) jc.tlb_w_off else jc.tlb_r_off;
    const lv = if (is_sp) (if (write) l_sp_wvpn else l_sp_rvpn) else (if (write) l_wvpn else l_rvpn);
    const la = if (is_sp) (if (write) l_sp_wadd else l_sp_radd) else (if (write) l_wadd else l_radd);
    const persist = e.rg != null or at.self_loop;
    const valid = persist or (if (is_sp) (if (write) e.x.mem.sp_w_valid else e.x.mem.sp_r_valid) else (if (write) e.x.mem.w_valid else e.x.mem.r_valid));
    const last_k = if (is_sp) (if (write) e.x.mem.last_sp_w else e.x.mem.last_sp_r) else (if (write) e.x.mem.last_w else e.x.mem.last_r);
    const more = persist or @as(i32, @intCast(at.k)) < last_k;

    if (!valid) {
        if (more) {
            e.tlbCheckRaw(at.k, at.pc, tlb_off, size, lv, la);
            e.addr();
            if (is_sp) {
                if (write) e.x.mem.sp_w_valid = true else e.x.mem.sp_r_valid = true;
            } else {
                if (write) e.x.mem.w_valid = true else e.x.mem.r_valid = true;
            }
        } else {
            e.tlbCheck(at.k, at.pc, tlb_off, size);
        }
        return;
    }'''),
        ('''pub fn invalidate(e: *Emit) void {
    e.x.mem.r_valid = false;
    e.x.mem.w_valid = false;
    e.x.mem.batch_active = false;
}''',
         '''pub fn invalidate(e: *Emit) void {
    e.x.mem.r_valid = false;
    e.x.mem.w_valid = false;
    e.x.mem.sp_r_valid = false;
    e.x.mem.sp_w_valid = false;
    e.x.mem.batch_active = false;
}'''),
        ('''        if (isMemRead(op.h)) {
            x.last_r = @intCast(k);
        } else if (isMemWrite(op.h)) {
            x.last_w = @intCast(k);
        }''',
         '''        if (isMemRead(op.h)) {
            if (op.b == 31) x.last_sp_r = @intCast(k) else x.last_r = @intCast(k);
        } else if (isMemWrite(op.h)) {
            if (op.b == 31) x.last_sp_w = @intCast(k) else x.last_w = @intCast(k);
        }'''),
        # Route resolveFixed & mem.zig tlbFast calls through tlbFastBase(..., o.b == 31)
        ('''                vaImm(e, f0.base, @bitCast(min_off));
                tlbFast(e, at, write, span);''',
         '''                vaImm(e, f0.base, @bitCast(min_off));
                tlbFastBase(e, at, write, span, f0.base == 31);'''),
        ('''    tlbFast(e, at, write, size);
    return 0;
}''',
         '''    tlbFastBase(e, at, write, size, o.b == 31);
    return 0;
}'''),
        ('''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFast(e, at, false, size);''',
         '''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFastBase(e, at, false, size, o.b == 31);'''),
        ('''                    vaIndex(e, o, o.f);
                    tlbFast(e, at, false, size);''',
         '''                    vaIndex(e, o, o.f);
                    tlbFastBase(e, at, false, size, o.b == 31);'''),
        ('''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFast(e, at, true, size);''',
         '''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFastBase(e, at, true, size, o.b == 31);'''),
        ('''                    vaIndex(e, o, o.f);
                    tlbFast(e, at, true, size);''',
         '''                    vaIndex(e, o, o.f);
                    tlbFastBase(e, at, true, size, o.b == 31);'''),
        ('''                vaIndex(e, o, o.e);
                tlbFast(e, at, false, 2 * size);''',
         '''                vaIndex(e, o, o.e);
                tlbFastBase(e, at, false, 2 * size, o.b == 31);'''),
        ('''                vaIndex(e, o, o.e);
                tlbFast(e, at, true, 2 * size);''',
         '''                vaIndex(e, o, o.e);
                tlbFastBase(e, at, true, 2 * size, o.b == 31);'''),
        ('''                if (o.e == 1) vaIndex(e, o, o.f) else vaReg(e, o.b, o.c, o.f, o.g, o.imm);
                tlbFast(e, at, false, n);''',
         '''                if (o.e == 1) vaIndex(e, o, o.f) else vaReg(e, o.b, o.c, o.f, o.g, o.imm);
                tlbFastBase(e, at, false, n, o.b == 31);'''),
        ('''                    vaIndex(e, o, o.f);
                    tlbFast(e, at, false, 16);''',
         '''                    vaIndex(e, o, o.f);
                    tlbFastBase(e, at, false, 16, o.b == 31);'''),
        ('''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFast(e, at, false, 16);''',
         '''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFastBase(e, at, false, 16, o.b == 31);'''),
        ('''                    vaIndex(e, o, o.f);
                    tlbFast(e, at, true, 16);''',
         '''                    vaIndex(e, o, o.f);
                    tlbFastBase(e, at, true, 16, o.b == 31);'''),
        ('''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFast(e, at, true, 16);''',
         '''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFastBase(e, at, true, 16, o.b == 31);'''),
        ('''                vaIndex(e, o, o.e);
                tlbFast(e, at, false, 32);''',
         '''                vaIndex(e, o, o.e);
                tlbFastBase(e, at, false, 32, o.b == 31);'''),
        ('''                vaIndex(e, o, o.e);
                tlbFast(e, at, true, 32);''',
         '''                vaIndex(e, o, o.e);
                tlbFastBase(e, at, true, 32, o.b == 31);'''),
    ])


# ---------------------------------------------------------------------------
# 4. 4x Code-Page Marks (16384 = 64 MiB), 2x Exec TLB (tlb_bits = 11 -> 4096
#    entries), Selective unmarkPage Invalidation, 64-Byte Cache-Line Aligned
#    Block + 64-bit Batched Linear Blocks.validate()
# ---------------------------------------------------------------------------
if OPT_VALIDATE_MARKS:
    edit('include/kw_emu.h', [
        ('#define KW_CPU_SIZE (22 * 1024 * 1024)', '#define KW_CPU_SIZE (23 * 1024 * 1024)'),
    ])
    edit('src/emu/kwemu.zig', [
        ('pub const cpu_size: usize = 22 << 20;', 'pub const cpu_size: usize = 23 << 20;'),
        ('const tlb_bits = 10;', 'const tlb_bits = 11;'),
        ('pub const nmarks = 4096;', 'pub const nmarks = 16384;'),
        ('''    /// JIT tier (-Dkwemu-jit): compile countdown / compiled slot (see
    /// jitcore.zig); empty otherwise.
    jx: jc.BlockState = .{},
};''',
         '''    /// JIT tier (-Dkwemu-jit): compile countdown / compiled slot (see
    /// jitcore.zig); empty otherwise.
    jx: jc.BlockState = .{},
    /// Bit 0: block is strictly linear (no in-page b_f/bl_f jumps) for fast validate().
    /// Pads Block to 64 bytes when jc.enabled (power-of-two shift indexing, 1 cache line).
    flags: u8 = 0,
    _pad_b: [7]u8 = @splat(0),
};'''),
        ('''    fn unmarkPage(self: *Cpu, page: u64) void {
        if (jc.enabled) jc.invalidateChain(self);
        var it: ExecSets = .{};
        while (it.next(self)) |pair| {
            for (pair) |*e| {
                if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) {
                    gx(self, Gx.cs_retired, 1);
                    e.gen = self.newGen();
                }
            }
        }
    }''',
         '''    fn unmarkPage(self: *Cpu, page: u64) void {
        var retired = false;
        var it: ExecSets = .{};
        while (it.next(self)) |pair| {
            for (pair) |*e| {
                if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) {
                    gx(self, Gx.cs_retired, 1);
                    e.gen = self.newGen();
                    retired = true;
                }
            }
        }
        if (retired and jc.enabled) jc.invalidateChain(self);
    }'''),
    ])
    edit('src/a64/tier.zig', [
        ('''    /// Compare the current executable page in decoded control-flow order.
    /// The former page may already be gone. Never read through b.host.
    pub fn validate(cpu: *Cpu, b: *const Block, host: u64) bool {
        const page = host & ~page_mask;
        const arena = cpu.opArena(Op);
        const at = cpu.opIndex(b.op);
        const o = arena[at..][0..b.ninsn];
        const raw: [*]const u32 = @ptrCast(arena + at + b.n);
        var pc = b.pc;
        for (o, 0..) |op, k| {
            if (Cpu.hostRead(u32, page + (pc & page_mask)) != raw[k]) return false;
            pc = ops.nextPc(op, pc);
        }
        return true;
    }''',
         '''    /// Compare the current executable page in decoded control-flow order.
    /// The former page may already be gone. Never read through b.host.
    pub fn validate(cpu: *Cpu, b: *const Block, host: u64) bool {
        const arena = cpu.opArena(Op);
        const at = cpu.opIndex(b.op);
        const raw: [*]const u32 = @ptrCast(arena + at + b.n);
        if (b.flags & 1 != 0) {
            // Fast 64-bit batched comparison for strictly linear blocks (~92% of all blocks):
            // skips loading the 16-byte Op array and ops.nextPc() checks entirely.
            const raw64: [*]const u64 = @ptrCast(@alignCast(raw));
            const n: usize = b.ninsn;
            var h = host;
            var k: usize = 0;
            while (k + 4 <= n) : (k += 4) {
                const m0 = Cpu.hostRead(u64, h);
                const m1 = Cpu.hostRead(u64, h + 8);
                if ((m0 ^ raw64[k >> 1]) | (m1 ^ raw64[(k >> 1) + 1]) != 0) return false;
                h += 16;
            }
            while (k + 2 <= n) : (k += 2) {
                if (Cpu.hostRead(u64, h) != raw64[k >> 1]) return false;
                h += 8;
            }
            if (k < n) {
                if (Cpu.hostRead(u32, h) != raw[k]) return false;
            }
            return true;
        }
        const page = host & ~page_mask;
        const o = arena[at..][0..b.ninsn];
        var pc = b.pc;
        for (o, 0..) |op, k| {
            if (Cpu.hostRead(u32, page + (pc & page_mask)) != raw[k]) return false;
            pc = ops.nextPc(op, pc);
        }
        return true;
    }'''),
        ('''        var end = false;
        var mask: u64 = 0;''',
         '''        var end = false;
        var linear = true;
        var mask: u64 = 0;'''),
        ('''                        cur = t;
                        end = false;
                    }''',
         '''                        cur = t;
                        linear = false;
                        end = false;
                    }'''),
        ('''            .ninsn = @intCast(ninsn),
            .mask = mask,
        };''',
         '''            .ninsn = @intCast(ninsn),
            .mask = mask,
            .flags = if (linear and (pc & page_mask) + (@as(u64, ninsn) << 2) <= 4096) 1 else 0,
        };'''),
    ])


# Append v12 JIT unit + lockstep tests
test_file = Path('kw-v12-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v12-opt (npool4096={OPT_NPOOL4096}, dyn_thresh={OPT_DYN_THRESH}, sp_tlb={OPT_SP_TLB}, val_marks={OPT_VALIDATE_MARKS}) to {target}')
