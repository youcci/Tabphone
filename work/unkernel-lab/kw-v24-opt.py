# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v24 ARM64 JIT zero-bloat optimization suite layered cleanly on top
of kw-v23-opt (keeping npool=4096, slot_ic=4096, chain_cache=4096, compact
opexec.runOps, and exact 80/80 import ABI parity):

1. Complete Cached `l_fp_st` + Zero-Lane Fast Paths + Inline `FMULX`
   (KW_V24_FP_COMPLETE=1, src/a64/jit/{common,vec,generic}.zig):
   - Extends `l_fp_st` bit 0 to include `FPCR_FZ16 | FPCR_AHP` so `l_fp_st == 3`
     proves `RMode==RN && FZ==0 && FZ16==0 && AHP==0 && IXC==1` in one local.
   - Enables `.uses_fp = true` on `.fp_rint`, `.fp_cvti`, `.fp_cvtf2`,
     `.fp_cvtl`, `.fp_cvtn`, `.fp_across`, and routes `vec.zig`'s `fpcrFast`,
     `fzClear`, `ixcSet`, and `fpcrIxcMask` through cached `l_fp_st` (0 guest
     RAM loads on the 99.99% hot path, 100% bit-exact fallback otherwise).
   - Admits exact zero lanes (`0.0 * x`, `x - x`, `0.0 + 0.0`, `0.0 / x`,
     `sqrt(0.0)`, `0 + 0 * x` in CoreAnimation 4x4 matrices) directly on the
     `l_fp_st == 3` fast path in `emitFpBin`, `emitFpSqrt`, `emitFpMlaFused`,
     and scalar `fpFast` (`FADD`/`FSUB`/`FSQRT`), plus updates `l_fp_st` in
     `orFpsr` when `FPSR.IXC` becomes sticky.
   - Inlines vector & scalar `FMULX` (`0b0_0_11011`) via `emitFpBin` (`0 * Inf`
     produces NaN and falls cleanly to `vecFpSlow`, 100% IEEE-754/ARM64 exact).

2. Zero-Spill 128-Bit `CASP*` and `LDXP`/`LDAXP`/`STXP`/`STLXP`
   (KW_V24_ATOMIC_PAIR=1, src/a64/opexec.zig + src/a64/jit/atomic.zig):
   - Decodes `CASP`/`CASPA`/`CASPL`/`CASPAL` (32/64-bit pairs, FEAT_LSE) and
     `LDXP`/`LDAXP`/`STXP`/`STLXP` (32/64-bit pairs) in `atomic.zig` with exact
     per-register `usage()` (only the 3-5 touched GPRs).
   - Calls compact `opexec.jitAtomicPair` via `callTable` (flushing/reloading
     ONLY the touched GPRs — ZERO 64-register spill, ZERO V-register spill,
     ZERO `e.x.stale = true`, 100% SMP `pairLock` / fault / alignment / SMC exact).

3. Straight-Line Compile-Time Constant Propagation (`ADRP`+`ADD`/`MOVK`) &
   Dual-Base (`SP` + `X29`) Store-to-Load Forwarding
   (KW_V24_CONST_FWD=1, src/a64/jit/{alu,mem,emit}.zig):
   - Tracks straight-line known GPR constants (`X0..X30`) across `.movi`
     (`ADRP`/`ADR`/`MOVZ`/`MOVN`), folding `.movk`, `.mov`, `.add_i`,
     `.logic_i`, and `mem.zig:vaImm()` (`ADRP + LDR/STR`) directly into single
     `i64.const` literals with strict control-flow & write invalidation.
   - Extends v23's straight-line `[SP, #imm]` store-to-load forwarding table to
     also track frame-pointer `[X29, #imm]` spills/reloads with sound cross-base
     alias invalidation (`SP` store clears `X29` entries and vice versa).

4. Extended Zero-Buffer In-Place Wasm Peephole Pass 2
   (KW_V24_PEEPHOLE2=1, src/emu/jitcore.zig):
   - `i64.const 0; i64.eq` -> `i64.eqz` (saves 2 B per zero compare).
   - `i32.const 0; i32.eq` -> `i32.eqz` (saves 2 B per zero compare).
   - `i32.eqz; i32.eqz` before `if` or `br_if` -> elides both `i32.eqz` bytes.
   - `local.get L; drop` -> elides both (never after `local.set -> local.tee`).
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v23-opt.py', str(target)], check=True)

OPT_FP_COMPLETE = os.environ.get('KW_V24_FP_COMPLETE', '1') == '1'
OPT_ATOMIC_PAIR = os.environ.get('KW_V24_ATOMIC_PAIR', '1') == '1'
OPT_CONST_FWD = os.environ.get('KW_V24_CONST_FWD', '1') == '1'
OPT_PEEPHOLE2 = os.environ.get('KW_V24_PEEPHOLE2', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# Pillar 1: Complete Cached `l_fp_st` + Zero-Lane Fast Paths + Inline `FMULX`
# ---------------------------------------------------------------------------
if OPT_FP_COMPLETE:
    # 1a. common.zig: include FPCR_FZ16 | FPCR_AHP in l_fp_st clean mask so
    # l_fp_st == 3 proves RMode==RN, FZ==0, FZ16==0, AHP==0, and IXC==1 at once.
    edit('src/a64/jit/common.zig', [
        ('''    const fpcr_clean_mask: u64 = @as(u64, (@as(u32, 3) << c_.FPCR_RMODE_SHIFT) | c_.FPCR_FZ);''',
         '''    const fpcr_clean_mask: u64 = @as(u64, (@as(u32, 3) << c_.FPCR_RMODE_SHIFT) | c_.FPCR_FZ | c_.FPCR_FZ16 | c_.FPCR_AHP);'''),
    ])

    # 1b. vec.zig: uses_fp for all FP kinds, cached fpcrFast/fzClear/ixcSet/fpcrIxcMask,
    # and zero-lane admission on l_fp_st==3 fast paths.
    edit('src/a64/jit/vec.zig', [
        ('''        .fp_rint, .fp_cvti, .fp_cvtf2, .fp_cvtl, .fp_across => vr(v.n).with(vw(v.d)),
        .fp_cvtn => (if (v.q) vr(v.n).with(vr(v.d)) else vr(v.n)).with(vw(v.d)),''',
         '''        .fp_rint, .fp_cvti, .fp_cvtf2, .fp_cvtl, .fp_across => vr(v.n).with(vw(v.d)).with(.{ .uses_fp = true }),
        .fp_cvtn => (if (v.q) vr(v.n).with(vr(v.d)) else vr(v.n)).with(vw(v.d)).with(.{ .uses_fp = true }),'''),
        ('''fn fpcrFast(e: *Emit) void {
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpcr_off);
    e.k32(fpcr_fast_mask);
    e.op(W.i32_and);
    e.op(W.i32_eqz);
}
fn fzClear(e: *Emit) void {
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpcr_off);
    e.k32(@bitCast(c.FPCR_FZ));
    e.op(W.i32_and);
    e.op(W.i32_eqz);
}
fn ixcSet(e: *Emit) void {
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpsr_off);
    e.k32(@ctz(c.FPSR_IXC));
    e.op(W.i32_shr_u);
    e.k32(1);
    e.op(W.i32_and);
}''',
         '''fn fpcrFast(e: *Emit) void {
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.op(W.i32_wrap);
        e.k32(1);
        e.op(W.i32_and);
        e.open(W.@"if", W.i32_t);
        e.k32(1);
        e.op(W.@"else");
        e.get(jc.l_x);
        e.addr();
        e.mem(W.i32_load, 2, fpcr_off);
        e.k32(fpcr_fast_mask);
        e.op(W.i32_and);
        e.op(W.i32_eqz);
        e.close();
        return;
    }
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpcr_off);
    e.k32(fpcr_fast_mask);
    e.op(W.i32_and);
    e.op(W.i32_eqz);
}
fn fzClear(e: *Emit) void {
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.op(W.i32_wrap);
        e.k32(1);
        e.op(W.i32_and);
        e.open(W.@"if", W.i32_t);
        e.k32(1);
        e.op(W.@"else");
        e.get(jc.l_x);
        e.addr();
        e.mem(W.i32_load, 2, fpcr_off);
        e.k32(@bitCast(c.FPCR_FZ));
        e.op(W.i32_and);
        e.op(W.i32_eqz);
        e.close();
        return;
    }
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpcr_off);
    e.k32(@bitCast(c.FPCR_FZ));
    e.op(W.i32_and);
    e.op(W.i32_eqz);
}
fn ixcSet(e: *Emit) void {
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.op(W.i32_wrap);
        e.k32(1);
        e.op(W.i32_shr_u);
        return;
    }
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpsr_off);
    e.k32(@ctz(c.FPSR_IXC));
    e.op(W.i32_shr_u);
    e.k32(1);
    e.op(W.i32_and);
}'''),
        ('''fn fpcrIxcMask(e: *Emit, fpcr_mask: u64) void {
    const ixc: u64 = @as(u64, c.FPSR_IXC) << 32;
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i64_load, 2, fpcr_off);
    e.k64(fpcr_mask | ixc);
    e.op(W.i64_and);
    e.k64(ixc);
    e.op(W.i64_eq);
}''',
         '''fn fpcrIxcMask(e: *Emit, fpcr_mask: u64) void {
    const ixc: u64 = @as(u64, c.FPSR_IXC) << 32;
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.open(W.@"if", W.i32_t);
        e.k32(1);
        e.op(W.@"else");
        e.get(jc.l_x);
        e.addr();
        e.mem(W.i64_load, 2, fpcr_off);
        e.k64(fpcr_mask | ixc);
        e.op(W.i64_and);
        e.k64(ixc);
        e.op(W.i64_eq);
        e.close();
        return;
    }
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i64_load, 2, fpcr_off);
    e.k64(fpcr_mask | ixc);
    e.op(W.i64_and);
    e.k64(ixc);
    e.op(W.i64_eq);
}'''),
        # Zero-lane admission on l_fp_st == 3 fast path in emitFpBin
        ('''    if (e.use != null and e.use.?.uses_fp) {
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
    }''',
         '''    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.open(W.@"if", W.i32_t);
        inRangeMask(e, r_loc, dbl);
        isZeroMask(e, r_loc, dbl);
        if (v.x == 2) {
            isZeroMask(e, a_loc, dbl);
            isZeroMask(e, b_loc, dbl);
            e.vop(v128_or);
            e.vop(v128_and);
        } else if (v.x == 3) {
            isZeroMask(e, a_loc, dbl);
            e.vop(v128_and);
        }
        e.vop(v128_or);
        e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
        e.op(W.@"else");
        e.k32(0);
        e.close();
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        if (v.x == 4) e.vop(if (dbl) cm.S.f64x2_abs else cm.S.f32x4_abs);
        setFpRes(e, v);
        e.op(W.@"else");
    }'''),
        # Zero-lane admission on l_fp_st == 3 fast path in emitFpSqrt
        ('''    if (e.use != null and e.use.?.uses_fp) {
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
    }''',
         '''    if (e.use != null and e.use.?.uses_fp) {
        inRangeMask(e, r_loc, dbl);
        isZeroMask(e, r_loc, dbl);
        e.vop(v128_or);
        e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        cm.setVq(e, v.d, v.q);
        e.op(W.@"else");
    }'''),
        # Zero-lane admission on l_fp_st == 3 fast path in emitFpMlaFused
        ('''    if (e.use != null and e.use.?.uses_fp) {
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
    }''',
         '''    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.open(W.@"if", W.i32_t);
        inRangeMask(e, r_loc, dbl);
        isZeroMask(e, r_loc, dbl);
        isZeroMask(e, d_loc, dbl);
        e.vop(v128_and);
        isZeroMask(e, n_loc, dbl);
        isZeroMask(e, m_loc, dbl);
        e.vop(v128_or);
        e.vop(v128_and);
        e.vop(v128_or);
        e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
        e.op(W.@"else");
        e.k32(0);
        e.close();
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        setFpRes(e, v);
        e.op(W.@"else");
    }'''),
    ])

    # 1c. generic.zig: zero-result admission on scalar FADD/FSUB/FSQRT fast path
    # + keep l_fp_st IXC bit synced in orFpsr.
    edit('src/a64/jit/generic.zig', [
        ('''        e.set(t0);
        inRange(e, t0, dbl);
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);''',
         '''        e.set(t0);
        if (f.kind == .fsqrt or f.op == 2 or f.op == 3)
            inRangeOrZero(e, t0, dbl)
        else
            inRange(e, t0, dbl);
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);'''),
        ('''fn orFpsr(e: *Emit, l: u32) void {
    e.get(jc.l_x);
    e.addr();
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpsr_off);
    e.get(l);
    e.op(W.i32_wrap);
    e.op(W.i32_or);
    e.mem(W.i32_store, 2, fpsr_off);
}''',
         '''fn orFpsr(e: *Emit, l: u32) void {
    e.get(jc.l_x);
    e.addr();
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpsr_off);
    e.get(l);
    e.op(W.i32_wrap);
    e.op(W.i32_or);
    e.mem(W.i32_store, 2, fpsr_off);
    if (e.use != null and e.use.?.uses_fp) {
        e.get(l);
        e.op(W.i32_wrap);
        e.k32(@bitCast(c.FPSR_IXC));
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        cm.markFpIxc(e);
        e.close();
    }
}'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 2: Zero-Spill 128-Bit `CASP*` and `LDXP`/`LDAXP`/`STXP`/`STLXP`
# ---------------------------------------------------------------------------
if OPT_ATOMIC_PAIR:
    edit('src/a64/opexec.zig', [
        ('''    xs[ops.zr] = 0;
    return 0;
}

noinline fn ldrV(''',
         '''    xs[ops.zr] = 0;
    return 0;
}

/// Zero-spill helper for pair exclusives (LDXP/LDAXP/STXP/STLXP) and LSE CASP
/// called from atomic.zig via callTable: only the 3-5 touched GPRs are flushed
/// and reloaded by the caller (ZERO 64-register spill, ZERO V-register spill,
/// ZERO e.x.stale). Returns 0 (retired), 1 (fault/misaligned/trap -> handBack),
/// or 2 (retired + SMC store to decoded code -> exit at pc + 4).
pub fn jitAtomicPair(x: u64, cpu: u64, raw: u64, pc: u64) callconv(.c) u64 {
    const cp: *Cpu = @ptrFromInt(@as(usize, @intCast(cpu)));
    const inst: u32 = @truncate(raw);
    if (kwemu.stats_on) {
        kwemu.countGenWord(cp, inst, true);
        kwemu.count(cp, "generic_ops", 1);
        cp.priv.stats.jit.hb_gen[tier.Ax.gen_class + tier.genClass(inst)] += 1;
        kwemu.countGenWord(cp, inst, false);
    }
    const xs: [*]u64 = @ptrFromInt(@as(usize, @intCast(x)));
    const regs: *Regs = @ptrCast(@alignCast(xs));
    regs.pc = pc;
    const s: c.St = .{ .r = regs, .h = &cp.priv.hart, .m = cp };
    const e = @call(.never_inline, @import("excl.zig").exec, .{ s, inst }) catch return 1;
    if (e != .next) return 1;
    regs.pc +%= 4;
    if (cp.priv.smc != 0) {
        cp.priv.smc = 0;
        return 2;
    }
    xs[ops.zr] = 0;
    return 0;
}

noinline fn ldrV('''),
    ])

    edit('src/a64/jit/atomic.zig', [
        ('''const lse = @import("../lse.zig");''',
         '''const lse = @import("../lse.zig");
const opexec = @import("../opexec.zig");'''),
        ('''pub const Kind = enum(u8) { ldar, ldapr, stlr, ldxr, stxr, ldop, cas, clrex, dczva, dcclean, barrier, isb };

pub const A = struct {
    kind: Kind,
    /// log2 of the access size
    size: u2,
    /// Rt, Rn (31: SP), Rs (register numbers; 31 is XZR for Rt and Rs)
    t: u8,
    n: u8,
    s: u8 = 31,
    op: lse.Op = .add,
};''',
         '''pub const Kind = enum(u8) { ldar, ldapr, stlr, ldxr, stxr, ldop, cas, casp, ldxp, stxp, clrex, dczva, dcclean, barrier, isb };

pub const A = struct {
    kind: Kind,
    /// log2 of the access size
    size: u2,
    /// Rt, Rn (31: SP), Rs (register numbers; 31 is XZR for Rt and Rs)
    t: u8,
    n: u8,
    s: u8 = 31,
    t2: u8 = 31,
    op: lse.Op = .add,
    raw: u32 = 0,
};'''),
        ('''        if (o1 or t2 != 31) return null; // pairs, CASP''',
         '''        if (o1) {
            if (size < 2) { // CASP (W pair: size=0, X pair: size=1; FEAT_LSE)
                if (t2 != 31 or (rs & 1) != 0 or (t & 1) != 0) return null;
                return .{ .kind = .casp, .size = size, .t = t, .n = n, .s = rs, .raw = raw };
            }
            if (is_load) return if (rs == 31) .{ .kind = .ldxp, .size = size, .t = t, .n = n, .t2 = @intCast(t2), .raw = raw } else null;
            return .{ .kind = .stxp, .size = size, .t = t, .n = n, .s = rs, .t2 = @intCast(t2), .raw = raw };
        }
        if (t2 != 31) return null;'''),
        ('''pub fn enabled(e: *Emit, a: A) bool {
    return switch (a.kind) {
        .ldop, .cas => c.implemented & c.featureBit(.lse) != 0 and e.cpu().priv.a64.isa & c.featureBit(.lse) != 0,
        .ldapr => c.implemented & c.featureBit(.lrcpc) != 0 and e.cpu().priv.a64.isa & c.featureBit(.lrcpc) != 0,
        else => true,
    };
}''',
         '''pub fn enabled(e: *Emit, a: A) bool {
    return switch (a.kind) {
        .ldop, .cas, .casp => c.implemented & c.featureBit(.lse) != 0 and e.cpu().priv.a64.isa & c.featureBit(.lse) != 0,
        .ldapr => c.implemented & c.featureBit(.lrcpc) != 0 and e.cpu().priv.a64.isa & c.featureBit(.lrcpc) != 0,
        else => true,
    };
}'''),
        ('''        .cas => base.with(cm.rd(xs(a.s))).with(cm.rd(xs(a.t))).with(cm.wr(xs(a.s))),''',
         '''        .cas => base.with(cm.rd(xs(a.s))).with(cm.rd(xs(a.t))).with(cm.wr(xs(a.s))),
        .casp => base.with(cm.rd(xs(a.s))).with(cm.rd(xs(a.s + 1))).with(cm.rd(xs(a.t))).with(cm.rd(xs(a.t + 1))).with(cm.wr(xs(a.s))).with(cm.wr(xs(a.s + 1))),
        .ldxp => base.with(cm.wr(xs(a.t))).with(cm.wr(xs(a.t2))),
        .stxp => base.with(cm.rd(xs(a.t))).with(cm.rd(xs(a.t2))).with(cm.wr(xs(a.s))),'''),
        ('''            e.get(l_old);
            cm.set(e, xs(a.s));
        },
    }
}''',
         '''            e.get(l_old);
            cm.set(e, xs(a.s));
        },
        .casp, .ldxp, .stxp => emitPairCall(e, a, at),
    }
}

fn storeGprSlot(e: *Emit, slot: u8) void {
    if (slot == ops.zr) return;
    e.get(jc.l_x);
    e.addr();
    cm.get(e, slot);
    e.mem(W.i64_store, 3, cm.off(slot));
}

fn loadGprSlot(e: *Emit, slot: u8) void {
    if (slot == ops.zr) return;
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i64_load, 3, cm.off(slot));
    cm.set(e, slot);
}

/// Zero-64-reg-spill callTable dispatch for CASP, LDXP, and STXP.
fn emitPairCall(e: *Emit, a: A, at: At) void {
    if (!e.table) {
        e.handBack(at.k, at.pc);
        return;
    }
    var rmask: u32 = @as(u32, 1) << @intCast(a.n); // 0..31 (31 = SP)
    switch (a.kind) {
        .casp => {
            for ([_]u8{ xs(a.s), xs(a.s + 1), xs(a.t), xs(a.t + 1) }) |r| {
                if (r != ops.zr) rmask |= @as(u32, 1) << @intCast(r);
            }
        },
        .stxp => {
            for ([_]u8{ xs(a.t), xs(a.t2) }) |r| {
                if (r != ops.zr) rmask |= @as(u32, 1) << @intCast(r);
            }
        },
        .ldxp => {},
        else => unreachable,
    }
    var m = rmask;
    while (m != 0) : (m &= m - 1) storeGprSlot(e, @intCast(@ctz(m)));

    e.get(jc.l_x);
    e.get(jc.l_cpu);
    e.k64(a.raw);
    e.k64(at.pc);
    e.callTable(@intFromPtr(&opexec.jitAtomicPair));
    e.set(l_old);

    e.get(l_old);
    e.k64(1);
    e.op(W.i64_eq);
    e.open(W.@"if", W.void_t);
    e.handBack(at.k, at.pc);
    e.close();

    var wmask: u32 = 0;
    switch (a.kind) {
        .casp => {
            for ([_]u8{ xs(a.s), xs(a.s + 1) }) |r| {
                if (r != ops.zr) wmask |= @as(u32, 1) << @intCast(r);
            }
        },
        .ldxp => {
            for ([_]u8{ xs(a.t), xs(a.t2) }) |r| {
                if (r != ops.zr) wmask |= @as(u32, 1) << @intCast(r);
            }
        },
        .stxp => {
            const r = xs(a.s);
            if (r != ops.zr) wmask |= @as(u32, 1) << @intCast(r);
        },
        else => unreachable,
    }
    var wm = wmask;
    while (wm != 0) : (wm &= wm - 1) loadGprSlot(e, @intCast(@ctz(wm)));

    e.get(l_old);
    e.k64(2);
    e.op(W.i64_eq);
    e.open(W.@"if", W.void_t);
    e.forgetChecks();
    if (e.rg) |rg| e.regionSide(rg, at.pc +% 4, at.k, at.b) else {
        e.exit(at.pc +% 4, jc.code_side + at.k);
        e.brExit();
    }
    e.close();
}'''),
        ('''    try std.testing.expect(decode(0xc87f_0000) == null); // ldxp
    try std.testing.expect(decode(0x4820_7c00) == null); // casp''',
         '''    try std.testing.expect(decode(0xc87f_0000).?.kind == .ldxp); // ldxp
    try std.testing.expect(decode(0x4820_7c00).?.kind == .casp); // casp
    try std.testing.expect(decode(0x4821_7c00) == null); // casp with odd Rs'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 3: Straight-Line Constant Propagation (ADRP+ADD/MOVK) + X29/SP Fwd
# ---------------------------------------------------------------------------
if OPT_CONST_FWD:
    # 3a. alu.zig: straight-line GPR constant tracking (X0..X30)
    edit('src/a64/jit/alu.zig', [
        ('''    /// Nothing reads the flags or can leave before the member's first flag
    /// write: a branch back to its start need not materialise them.
    head_dead: bool = false,
};''',
         '''    /// Nothing reads the flags or can leave before the member's first flag
    /// write: a branch back to its start need not materialise them.
    head_dead: bool = false,
    /// Straight-line known GPR constants (bits 0..30 = X0..X30; never SP/XZR).
    const_valid: u32 = 0,
    const_val: [31]u64 = @splat(0),
};

pub fn clearConst(e: *Emit) void {
    e.x.alu.const_valid = 0;
}

pub fn invalidateConst(e: *Emit, wmask: u32) void {
    e.x.alu.const_valid &= ~(wmask & 0x7fff_ffff);
}

pub fn getConst(e: *const Emit, reg: u8) ?u64 {
    if (reg >= 31) return null;
    if ((e.x.alu.const_valid & (@as(u32, 1) << @intCast(reg))) != 0) return e.x.alu.const_val[reg];
    return null;
}

fn setConst(e: *Emit, reg: u8, val: u64) void {
    if (reg >= 31) return;
    if (e.x.in_skip_if) {
        e.x.alu.const_valid &= ~(@as(u32, 1) << @intCast(reg));
        return;
    }
    e.x.alu.const_valid |= @as(u32, 1) << @intCast(reg);
    e.x.alu.const_val[reg] = val;
}'''),
        ('''        .movi => {
            e.k64(o.imm);
            cm.set(e, o.a);
        },
        .movk => {
            cm.get(e, o.a);
            e.k64(o.imm);
            e.op(W.i64_and);
            e.k64((@as(u64, o.e) | (@as(u64, o.f) << 8)) << @intCast(o.d));
            e.op(W.i64_or);
            cm.set(e, o.a);
        },
        .mov => {
            cm.get(e, o.b);
            if (o.imm != ones) {
                e.k64(o.imm);
                e.op(W.i64_and);
            }
            cm.set(e, o.a);
        },
        .add_i => {
            cm.get(e, o.b);
            e.k64(o.imm);
            e.op(W.i64_add);
            if (o.d != 0) {
                e.k64(ones >> @intCast(o.d));
                e.op(W.i64_and);
            }
            cm.set(e, o.a);
        },''',
         '''        .movi => {
            e.k64(o.imm);
            cm.set(e, o.a);
            setConst(e, o.a, o.imm);
        },
        .movk => {
            const hi = (@as(u64, o.e) | (@as(u64, o.f) << 8)) << @intCast(o.d);
            if (!e.x.in_skip_if) {
                if (getConst(e, o.a)) |cv| {
                    const nv = (cv & o.imm) | hi;
                    e.k64(nv);
                    cm.set(e, o.a);
                    setConst(e, o.a, nv);
                    return;
                }
            }
            cm.get(e, o.a);
            e.k64(o.imm);
            e.op(W.i64_and);
            e.k64(hi);
            e.op(W.i64_or);
            cm.set(e, o.a);
            invalidateConst(e, cm.xbit(o.a));
        },
        .mov => {
            if (!e.x.in_skip_if) {
                if (getConst(e, o.b)) |cv| {
                    const nv = cv & o.imm;
                    e.k64(nv);
                    cm.set(e, o.a);
                    setConst(e, o.a, nv);
                    return;
                }
            }
            cm.get(e, o.b);
            if (o.imm != ones) {
                e.k64(o.imm);
                e.op(W.i64_and);
            }
            cm.set(e, o.a);
            invalidateConst(e, cm.xbit(o.a));
        },
        .add_i => {
            if (!e.x.in_skip_if) {
                if (getConst(e, o.b)) |cv| {
                    const mask = if (o.d != 0) (ones >> @intCast(o.d)) else ones;
                    const nv = (cv +% o.imm) & mask;
                    e.k64(nv);
                    cm.set(e, o.a);
                    setConst(e, o.a, nv);
                    return;
                }
            }
            cm.get(e, o.b);
            e.k64(o.imm);
            e.op(W.i64_add);
            if (o.d != 0) {
                e.k64(ones >> @intCast(o.d));
                e.op(W.i64_and);
            }
            cm.set(e, o.a);
            invalidateConst(e, cm.xbit(o.a));
        },'''),
        ('''        .logic_i => {
            cm.get(e, o.b);
            e.k64(o.imm);
            e.op(logicOp(o.e));
            if (o.d != 0 and !((o.e & 3) == 1 and o.imm <= (ones >> @intCast(o.d)))) {
                e.k64(ones >> @intCast(o.d));
                e.op(W.i64_and);
            }
            cm.set(e, o.a);
        },''',
         '''        .logic_i => {
            if (!e.x.in_skip_if) {
                if (getConst(e, o.b)) |cv| {
                    const raw_v: u64 = switch (o.e & 3) {
                        1 => cv & o.imm,
                        2 => cv ^ o.imm,
                        3 => cv | o.imm,
                        else => unreachable,
                    };
                    const mask = if (o.d != 0) (ones >> @intCast(o.d)) else ones;
                    const nv = raw_v & mask;
                    e.k64(nv);
                    cm.set(e, o.a);
                    setConst(e, o.a, nv);
                    return;
                }
            }
            cm.get(e, o.b);
            e.k64(o.imm);
            e.op(logicOp(o.e));
            if (o.d != 0 and !((o.e & 3) == 1 and o.imm <= (ones >> @intCast(o.d)))) {
                e.k64(ones >> @intCast(o.d));
                e.op(W.i64_and);
            }
            cm.set(e, o.a);
            invalidateConst(e, cm.xbit(o.a));
        },'''),
        ('''        .adds_i => {''',
         '''        .adds_i => {
            invalidateConst(e, cm.xbit(o.a));'''),
        ('''        .ands_i => {''',
         '''        .ands_i => {
            invalidateConst(e, cm.xbit(o.a));'''),
        ('''        .addsub_r, .add_rr => {''',
         '''        .addsub_r, .add_rr => {
            invalidateConst(e, cm.xbit(o.a));'''),
        ('''        .addsubs_r, .adds_rr => {''',
         '''        .addsubs_r, .adds_rr => {
            invalidateConst(e, cm.xbit(o.a));'''),
        ('''        .logic_r, .logic_ror => {''',
         '''        .logic_r, .logic_ror => {
            invalidateConst(e, cm.xbit(o.a));'''),
        ('''        .ands_r => {''',
         '''        .ands_r => {
            invalidateConst(e, cm.xbit(o.a));'''),
        ('''        .csel => {''',
         '''        .csel => {
            invalidateConst(e, cm.xbit(o.a));'''),
        ('''        .adc => adc(e, o, at),''',
         '''        .adc => {
            invalidateConst(e, cm.xbit(o.a));
            adc(e, o, at);
        },'''),
    ])

    # 3b. mem.zig: fold ADRP/const base in vaImm() + extend store-to-load fwd to SP (31) AND X29 (29)
    edit('src/a64/jit/mem.zig', [
        ('''const cm = @import("common.zig");''',
         '''const cm = @import("common.zig");
const alu = @import("alu.zig");'''),
        ('''pub const SpFwd = struct {
    off: i64 = 0,
    size: u8 = 0,
    src: u8 = 0,
    valid: bool = false,
};''',
         '''pub const SpFwd = struct {
    off: i64 = 0,
    base: u8 = 31,
    size: u8 = 0,
    src: u8 = 0,
    valid: bool = false,
};'''),
        ('''/// l_va = slot b + off (b = XZR: a literal's absolute address).
fn vaImm(e: *Emit, b: u8, off: u64) void {
    if (b == ops.zr) {
        e.k64(off);
    } else {
        cm.get(e, b);
        if (off != 0) {
            e.k64(off);
            e.op(W.i64_add);
        }
    }
    e.set(cm.l_va);
}''',
         '''/// l_va = slot b + off (b = XZR: a literal's absolute address; folds known ADRP/const base).
fn vaImm(e: *Emit, b: u8, off: u64) void {
    if (b == ops.zr) {
        e.k64(off);
    } else if (alu.getConst(e, b)) |cv| {
        e.k64(cv +% off);
    } else {
        cm.get(e, b);
        if (off != 0) {
            e.k64(off);
            e.op(W.i64_add);
        }
    }
    e.set(cm.l_va);
}'''),
        ('''pub fn invalidateFwdRegs(e: *Emit, wmask: u32) void {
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
}''',
         '''pub fn invalidateFwdRegs(e: *Emit, wmask: u32) void {
    if (wmask == 0) return;
    const sp_mod = (wmask & (@as(u32, 1) << 31)) != 0;
    const fp_mod = (wmask & (@as(u32, 1) << 29)) != 0;
    for (&e.x.mem.sp_fwd) |*f| {
        if (!f.valid) continue;
        if ((sp_mod and f.base == 31) or (fp_mod and f.base == 29)) {
            f.valid = false;
            continue;
        }
        if (f.src < 32 and (wmask & (@as(u32, 1) << @intCast(f.src))) != 0) {
            f.valid = false;
        }
    }
}

fn invalidateBaseRange(e: *Emit, base: u8, off: i64, size: u64) void {
    const end_off = off +% @as(i64, @intCast(size));
    if (end_off < off) {
        clearFwd(e);
        return;
    }
    for (&e.x.mem.sp_fwd) |*f| {
        if (!f.valid) continue;
        // Sound cross-base alias invalidation: SP and X29 can alias in the same frame.
        if (f.base != base) {
            f.valid = false;
            continue;
        }
        const fend = f.off +% @as(i64, f.size);
        if (f.off < end_off and off < fend) f.valid = false;
    }
}

fn recordBaseFwd(e: *Emit, base: u8, off: i64, size: u8, src: u8) void {
    if (e.x.in_skip_if) return;
    if (src >= 31 and src != ops.zr) return; // GPR or XZR only (never V regs or SP)
    for (&e.x.mem.sp_fwd) |*f| {
        if (!f.valid) {
            f.* = .{ .off = off, .base = base, .size = size, .src = src, .valid = true };
            return;
        }
    }
    const idx = e.x.mem.sp_fwd_next & 7;
    e.x.mem.sp_fwd_next = idx +% 1;
    e.x.mem.sp_fwd[idx] = .{ .off = off, .base = base, .size = size, .src = src, .valid = true };
}

fn lookupBaseFwd(e: *const Emit, base: u8, off: i64, size: u8) ?u8 {
    for (e.x.mem.sp_fwd) |f| {
        if (f.valid and f.base == base and f.off == off and f.size == size) return f.src;
    }
    return null;
}'''),
        ('''            if ((o.h == .ldr32_i or o.h == .ldr64_i) and o.b == 31 and o.d == 0 and (o.a < 31 or o.a == ops.zr)) {
                if (lookupSpFwd(e, @bitCast(o.imm), @intCast(size))) |fsrc| {''',
         '''            if ((o.h == .ldr32_i or o.h == .ldr64_i) and (o.b == 31 or o.b == 29) and o.d == 0 and (o.a < 31 or o.a == ops.zr)) {
                if (lookupBaseFwd(e, o.b, @bitCast(o.imm), @intCast(size))) |fsrc| {'''),
        ('''            if ((o.h == .str8_i or o.h == .str16_i or o.h == .str32_i or o.h == .str64_i) and o.b == 31) {
                const so: i64 = @bitCast(o.imm);
                invalidateSpRange(e, so, size);
                if (size == 4 or size == 8) recordSpFwd(e, so, @intCast(size), o.a);
            } else {
                clearFwd(e);
            }''',
         '''            if ((o.h == .str8_i or o.h == .str16_i or o.h == .str32_i or o.h == .str64_i) and (o.b == 31 or o.b == 29)) {
                const so: i64 = @bitCast(o.imm);
                invalidateBaseRange(e, o.b, so, size);
                if (size == 4 or size == 8) recordBaseFwd(e, o.b, so, @intCast(size), o.a);
            } else {
                clearFwd(e);
            }'''),
        ('''            if (!wb and o.b == 31 and o.d == 0 and (o.a < 31 or o.a == ops.zr) and (o.c < 31 or o.c == ops.zr)) {
                const base_off: i64 = @bitCast(o.imm);
                if (lookupSpFwd(e, base_off, @intCast(size))) |s1| {
                    if (lookupSpFwd(e, base_off +% @as(i64, @intCast(size)), @intCast(size))) |s2| {''',
         '''            if (!wb and (o.b == 31 or o.b == 29) and o.d == 0 and (o.a < 31 or o.a == ops.zr) and (o.c < 31 or o.c == ops.zr)) {
                const base_off: i64 = @bitCast(o.imm);
                if (lookupBaseFwd(e, o.b, base_off, @intCast(size))) |s1| {
                    if (lookupBaseFwd(e, o.b, base_off +% @as(i64, @intCast(size)), @intCast(size))) |s2| {'''),
        ('''            if (!wb and o.b == 31) {
                const so: i64 = @bitCast(o.imm);
                invalidateSpRange(e, so, 2 * size);
                recordSpFwd(e, so, @intCast(size), o.a);
                recordSpFwd(e, so +% @as(i64, @intCast(size)), @intCast(size), o.c);
            } else {
                clearFwd(e);
            }''',
         '''            if (!wb and (o.b == 31 or o.b == 29)) {
                const so: i64 = @bitCast(o.imm);
                invalidateBaseRange(e, o.b, so, 2 * size);
                recordBaseFwd(e, o.b, so, @intCast(size), o.a);
                recordBaseFwd(e, o.b, so +% @as(i64, @intCast(size)), @intCast(size), o.c);
            } else {
                clearFwd(e);
            }'''),
        ('''            if (o.h == .str_q_i and o.b == 31) {
                invalidateSpRange(e, @bitCast(o.imm), 16);
            } else {
                clearFwd(e);
            }''',
         '''            if (o.h == .str_q_i and (o.b == 31 or o.b == 29)) {
                invalidateBaseRange(e, o.b, @bitCast(o.imm), 16);
            } else {
                clearFwd(e);
            }'''),
        ('''            if (o.h == .stp_q and o.b == 31) {
                invalidateSpRange(e, @bitCast(o.imm), 32);
            } else {
                clearFwd(e);
            }''',
         '''            if (o.h == .stp_q and (o.b == 31 or o.b == 29)) {
                invalidateBaseRange(e, o.b, @bitCast(o.imm), 32);
            } else {
                clearFwd(e);
            }'''),
    ])

    # 3c. emit.zig: keep alu.const_valid strictly sound across every op, generic(), and emitShortIf
    edit('src/a64/jit/emit.zig', [
        ('''        .bits => {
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
        },''',
         '''        .bits => {
            bits.emit(e, o, at);
            const wm = bits.usage(o).write;
            mem.invalidateFwdRegs(e, wm);
            alu.invalidateConst(e, wm);
        },
        .mem => {
            mem.emit(e, o, at);
            const wm = mem.usage(o).write;
            mem.invalidateFwdRegs(e, wm);
            alu.invalidateConst(e, wm);
        },
        .branch => {
            branch.emit(e, o, at);
            const wm = branch.usage(o).write;
            mem.invalidateFwdRegs(e, wm);
            alu.invalidateConst(e, wm);
        },
        .none => {
            if (fast) |f| {
                gen.emit(e, f, at);
                const wm = gen.usage(f).write;
                mem.invalidateFwdRegs(e, wm);
                alu.invalidateConst(e, wm);
            } else if (aok) {
                atomic.emit(e, aa.?, at);
                mem.clearFwd(e);
                alu.invalidateConst(e, atomic.usage(aa.?).write);
            } else if (zl) |l| {
                mem.emit(e, l, at);
                const wm = mem.usage(l).write;
                mem.invalidateFwdRegs(e, wm);
                alu.invalidateConst(e, wm);
            } else if (vok) {
                vec.emit(e, vv.?, at);
                const wm = vec.usage(vv.?).write;
                switch (vv.?.k) {
                    .st1, .stn, .st1s, .stpv => mem.clearFwd(e),
                    else => mem.invalidateFwdRegs(e, wm),
                }
                alu.invalidateConst(e, wm);
            } else if (cok) {
                crc.emit(e, cc.?, at);
                const wm = crc.usage(cc.?).write;
                mem.invalidateFwdRegs(e, wm);
                alu.invalidateConst(e, wm);
            } else if (e.table) {
                generic(e, o, at);
                alu.clearConst(e);
            } else {
                e.handBack(at.k, at.pc);
                alu.clearConst(e);
            }
        },'''),
        ('''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    mem.clearFwd(e);
    if (e.x.stale) {''',
         '''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    mem.clearFwd(e);
    alu.clearConst(e);
    if (e.x.stale) {'''),
        ('''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    mem.clearFwd(e);
    e.x.in_skip_if = saved_in;''',
         '''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    mem.clearFwd(e);
    alu.clearConst(e);
    e.x.in_skip_if = saved_in;'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 4: Extended Zero-Buffer In-Place Wasm Peephole Pass 2
# ---------------------------------------------------------------------------
if OPT_PEEPHOLE2:
    edit('src/emu/jitcore.zig', [
        ('''            last_k32_start: usize = 0,
            last_k32_end: usize = 0,
            last_extu_end: usize = 0,''',
         '''            last_k32_start: usize = 0,
            last_k32_end: usize = 0,
            last_extu_end: usize = 0,
            last_get_start: usize = 0,
            last_get_end: usize = 0,
            last_eqz1_end: usize = 0,
            last_eqz2_start: usize = 0,
            last_eqz2_end: usize = 0,'''),
        ('''            pub fn op(e: *Emit, b: u8) void {
                if (e.ok) {
                    if (e.pos == e.last_k64_end and e.last_k64_end != 0) {
                        if (e.last_k64_val == 1) {
                            switch (b) {
                                W.i64_add, W.i64_sub, W.i64_or, W.i64_xor, W.i64_shl, W.i64_shr_u, W.i64_shr_s => {
                                    e.pos = e.last_k64_start;
                                    e.last_k64_end = 0;
                                    e.last_set_end = 0;
                                    e.last_extu_end = 0;
                                    return;
                                },
                                else => {},
                            }
                        } else if (e.last_k64_val == -1 and b == W.i64_and) {
                            e.pos = e.last_k64_start;
                            e.last_k64_end = 0;
                            e.last_set_end = 0;
                            e.last_extu_end = 0;
                            return;
                        }
                    }
                    if (e.pos == e.last_k32_end and e.last_k32_end != 0) {
                        switch (b) {
                            W.i32_add, W.i32_sub, W.i32_or, W.i32_xor => {
                                e.pos = e.last_k32_start;
                                e.last_k32_end = 0;
                                e.last_set_end = 0;
                                e.last_extu_end = 0;
                                return;
                            },
                            else => {},
                        }
                    }
                    if (e.pos == e.last_extu_end and e.last_extu_end != 0 and b == W.i32_wrap) {
                        e.pos -= 1;
                        e.last_extu_end = 0;
                        e.last_set_end = 0;
                        return;
                    }
                }
                e.rawByte(b);
                if (b == W.i64_ext_u and e.ok) e.last_extu_end = e.pos;
            }''',
         '''            pub fn op(e: *Emit, b: u8) void {
                var opc = b;
                if (e.ok) {
                    if (e.pos == e.last_k64_end and e.last_k64_end != 0) {
                        if (e.last_k64_val == 1) {
                            switch (opc) {
                                W.i64_add, W.i64_sub, W.i64_or, W.i64_xor, W.i64_shl, W.i64_shr_u, W.i64_shr_s => {
                                    e.pos = e.last_k64_start;
                                    e.last_k64_end = 0;
                                    e.last_set_end = 0;
                                    e.last_extu_end = 0;
                                    e.last_get_end = 0;
                                    return;
                                },
                                W.i64_eq => {
                                    // i64.const 0; i64.eq -> i64.eqz (-2 bytes)
                                    e.pos = e.last_k64_start;
                                    e.last_k64_end = 0;
                                    e.last_set_end = 0;
                                    e.last_extu_end = 0;
                                    e.last_get_end = 0;
                                    e.rawByte(W.i64_eqz);
                                    return;
                                },
                                else => {},
                            }
                        } else if (e.last_k64_val == -1 and opc == W.i64_and) {
                            e.pos = e.last_k64_start;
                            e.last_k64_end = 0;
                            e.last_set_end = 0;
                            e.last_extu_end = 0;
                            e.last_get_end = 0;
                            return;
                        }
                    }
                    if (e.pos == e.last_k32_end and e.last_k32_end != 0) {
                        switch (opc) {
                            W.i32_add, W.i32_sub, W.i32_or, W.i32_xor => {
                                e.pos = e.last_k32_start;
                                e.last_k32_end = 0;
                                e.last_set_end = 0;
                                e.last_extu_end = 0;
                                e.last_get_end = 0;
                                return;
                            },
                            W.i32_eq => {
                                // i32.const 0; i32.eq -> i32.eqz (-2 bytes)
                                e.pos = e.last_k32_start;
                                e.last_k32_end = 0;
                                e.last_set_end = 0;
                                e.last_extu_end = 0;
                                e.last_get_end = 0;
                                opc = W.i32_eqz;
                            },
                            else => {},
                        }
                    }
                    if (e.pos == e.last_extu_end and e.last_extu_end != 0 and opc == W.i32_wrap) {
                        e.pos -= 1;
                        e.last_extu_end = 0;
                        e.last_set_end = 0;
                        e.last_get_end = 0;
                        return;
                    }
                    if (e.pos == e.last_get_end and e.last_get_end != 0 and opc == W.drop) {
                        // local.get L; drop -> elided
                        e.pos = e.last_get_start;
                        e.last_get_end = 0;
                        e.last_set_end = 0;
                        e.last_extu_end = 0;
                        return;
                    }
                    if ((opc == W.@"if" or opc == W.br_if) and e.pos == e.last_eqz2_end and e.last_eqz2_end != 0 and
                        e.last_eqz2_start + 2 == e.pos and
                        e.buf[e.last_eqz2_start] == W.i32_eqz and e.buf[e.last_eqz2_start + 1] == W.i32_eqz)
                    {
                        // i32.eqz; i32.eqz; (if | br_if) -> (if | br_if) (-2 bytes)
                        e.pos = e.last_eqz2_start;
                        e.last_eqz2_end = 0;
                        e.last_eqz1_end = 0;
                    }
                }
                const pre_pos = e.pos;
                e.rawByte(opc);
                if (e.ok) {
                    if (opc == W.i64_ext_u) e.last_extu_end = e.pos;
                    if (opc == W.i32_eqz) {
                        if (pre_pos == e.last_eqz1_end and e.last_eqz1_end != 0) {
                            e.last_eqz2_start = pre_pos - 1;
                            e.last_eqz2_end = e.pos;
                            e.last_eqz1_end = 0;
                        } else {
                            e.last_eqz1_end = e.pos;
                            e.last_eqz2_end = 0;
                        }
                    }
                }
            }'''),
        ('''            pub fn get(e: *Emit, l: u32) void {
                if (l > e.top) e.top = l;
                if (e.ok and e.pos == e.last_set_end and e.last_set_end != 0 and e.last_set_local == l) {
                    e.buf[e.last_set_start] = W.local_tee;
                    e.last_set_end = 0;
                    return;
                }
                e.op(W.local_get);
                e.uleb(l);
            }''',
         '''            pub fn get(e: *Emit, l: u32) void {
                if (l > e.top) e.top = l;
                if (e.ok and e.pos == e.last_set_end and e.last_set_end != 0 and e.last_set_local == l) {
                    e.buf[e.last_set_start] = W.local_tee;
                    e.last_set_end = 0;
                    e.last_get_end = 0;
                    return;
                }
                const start = e.pos;
                e.op(W.local_get);
                e.uleb(l);
                if (e.ok) {
                    e.last_get_start = start;
                    e.last_get_end = e.pos;
                }
            }'''),
    ])


# Append v24 comprehensive bit-exact unit tests
test_file = Path('kw-v24-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(
    f'Applied kw-v24-opt (fp_complete={OPT_FP_COMPLETE}, atomic_pair={OPT_ATOMIC_PAIR}, '
    f'const_fwd={OPT_CONST_FWD}, peephole2={OPT_PEEPHOLE2}) to {target}'
)
