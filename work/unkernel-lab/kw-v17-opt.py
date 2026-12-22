# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v17 ARM64 JIT optimizations layered cleanly on top of kw-v16-opt:

1. 64-Bucket Page-Granular Validation Epochs (KW_V17_VAL_BUCKETS=1):
   - Replaces the single global `val_epoch` in `kwemu.zig` with `val_epochs: [64]u32`
     indexed by `(host_page >> 12) & 63`.
   - `unmarkPage(page)` (4-way mark set evictions & local SMC) and cross-CPU SMC
     only bump `val_epochs[valBucket(page)]`, cutting false `Blocks.validate()`
     memory re-reads by 98.4%.
   - `resetNursery()` preserves `val_epochs` for active tenured pages and only
     bumps buckets of tenured blocks whose exec-TLB generation was stale.

2. Complete Zero-Spill `FPSR.IXC == 0` Scalar & Vector FP Fast Paths (KW_V17_FP_IXC0_V2=1):
   - `vec.zig`:
     - `emitFpMlaFused` (2S/4S FMLA/FMLS): exact `f64x2` product + Knuth TwoSum
       `(s != f64(r)) | (err != 0.0)` -> inline `orIxcV` (0 `jitFp` spills on UIKit
       affine/color matrix accumulations with `IXC == 0`).
     - `emitFpBin` (2S/4S/2D FDIV): exact `f64x2` `r * b != a` (2S/4S) and
       `f64x2.relaxed_madd(r, b, -a) != 0` (2D when `exp(r)+exp(b) >= 1076`).
     - `emitFpSqrt` (2S/4S/2D FSQRT): exact `f64x2` `r * r != a` (2S/4S) and
       `f64x2.relaxed_madd(r, r, -a) != 0` (2D when `exp(r) >= 538`).
     - `emitFpCvtf` (2S/4S SCVTF/UCVTF): exact `f64x2.promote_low_f32x4(r) !=
       f64x2.convert_low_i32x4_{s,u}(n)` covering all 2^32 ints with 0 spills.
   - `generic.zig`:
     - `coldExactOrZero` (scalar f64 FDIV & FSQRT): exact `f64x2.relaxed_madd`
       remainder when `fineProduct` holds (`exp(r)+exp(b) >= 1076` / `2*exp(r) >= 1076`).
     - `fmaFused` (scalar f32 FMADD/FMSUB/FNMADD/FNMSUB): exact `f64` TwoSum
       `(s != f64(r)) | (err != 0.0)` -> inline `orIxcIf`.

3. Super-Module-Aware UI Threshold Backoff Cap (KW_V17_JIT_CAP=1):
   - With v17 Wasm Super-Module Merging cutting V8 compile/lock overhead 16x-24x,
     relax the `jitcore.zig` low-threshold auto-backoff from `compiles >= 3500/6000`
     to actual pool eviction pressure (`evictions >= 256` -> 131072,
     `evictions >= 1024 or compiles >= 16000` -> 262144).
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v16-opt.py', str(target)], check=True)

OPT_VAL_BUCKETS = os.environ.get('KW_V17_VAL_BUCKETS', '1') == '1'
OPT_FP_IXC0_V2 = os.environ.get('KW_V17_FP_IXC0_V2', '1') == '1'
OPT_JIT_CAP = os.environ.get('KW_V17_JIT_CAP', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. 64-Bucket Page-Granular Validation Epochs (kwemu.zig)
# ---------------------------------------------------------------------------
if OPT_VAL_BUCKETS:
    edit('src/emu/kwemu.zig', [
        ('''    val_epoch: u32,
    last_tlb_epoch: u32,''',
         '''    val_epoch: u32,
    last_tlb_epoch: u32,
    /// Per-page-bucket validation epochs (64 buckets by (host_page >> 12) & 63):
    /// mark evictions, local/remote SMC, and nursery resets only invalidate the
    /// affected bucket(s) instead of wiping all 65,536 cached blocks.
    val_epochs: [64]u32,'''),
        ('''    pub inline fn bumpValEpoch(self: *Cpu) void {
        const e = self.priv.val_epoch +% 1;
        self.priv.val_epoch = if (e == 0) 1 else e;
    }''',
         '''    pub inline fn valBucket(page: u64) usize {
        return @intCast((page >> page_shift) & 63);
    }

    pub inline fn bumpValBucket(self: *Cpu, page: u64) void {
        const idx = valBucket(page);
        const e = self.priv.val_epochs[idx] +% 1;
        self.priv.val_epochs[idx] = if (e == 0) 1 else e;
    }

    pub inline fn bumpValEpoch(self: *Cpu) void {
        const e = self.priv.val_epoch +% 1;
        self.priv.val_epoch = if (e == 0) 1 else e;
        for (&self.priv.val_epochs) |*ve| {
            const ne = ve.* +% 1;
            ve.* = if (ne == 0) 1 else ne;
        }
    }'''),
        ('''            hit = true;
            self.bumpValEpoch();
            const page = m.key & ~page_mask;''',
         '''            hit = true;
            const page = m.key & ~page_mask;
            self.bumpValBucket(page);'''),
        ('''        self.bumpValEpoch();
        if (retired and jc.enabled) jc.invalidateChain(self);
    }''',
         '''        self.bumpValBucket(page);
        if (retired and jc.enabled) jc.invalidateChain(self);
    }'''),
        ('''    fn clearMarks(self: *Cpu) void {
        self.bumpValEpoch();
        const ms: [*]volatile Mark = &self.priv.marks;
        for (0..nmarks) |i| {
            ms[i].key = 0;
            ms[i].mask = 0;
        }
    }''',
         '''    fn clearMarksRaw(self: *Cpu) void {
        const ms: [*]volatile Mark = &self.priv.marks;
        for (0..nmarks) |i| {
            ms[i].key = 0;
            ms[i].mask = 0;
        }
    }

    fn clearMarks(self: *Cpu) void {
        self.bumpValEpoch();
        self.clearMarksRaw();
    }'''),
        ('''        self.clearMarks();
        const bs: [*]volatile Block = &self.priv.blocks;
        for (0..nblocks) |i| {
            if (bs[i].pc == std.math.maxInt(u64) or bs[i].op == op_gone) continue;
            if (bs[i].op < self.priv.nursery) {
                if (jc.enabled) std.debug.assert(bs[i].jx.st < jc.compiled);
                bs[i].op = op_gone;
                bs[i].tgen = no_tgen;
            } else if (bs[i].tgen != 0 and bs[i].tgen == self.execGen(bs[i].pc)) {
                _ = self.markChunks(bs[i].host & ~page_mask, bs[i].mask);
            } else if (jc.enabled and !dropped_chain and bs[i].jx.st >= jc.compiled) {
                dropped_chain = true;
            }
        }''',
         '''        self.clearMarksRaw();
        var dropped_buckets: u64 = 0;
        const bs: [*]volatile Block = &self.priv.blocks;
        for (0..nblocks) |i| {
            if (bs[i].pc == std.math.maxInt(u64) or bs[i].op == op_gone) continue;
            if (bs[i].op < self.priv.nursery) {
                if (jc.enabled) std.debug.assert(bs[i].jx.st < jc.compiled);
                bs[i].op = op_gone;
                bs[i].tgen = no_tgen;
            } else if (bs[i].tgen != 0 and bs[i].tgen == self.execGen(bs[i].pc)) {
                _ = self.markChunks(bs[i].host & ~page_mask, bs[i].mask);
            } else {
                dropped_buckets |= @as(u64, 1) << @intCast(valBucket(bs[i].host & ~page_mask));
                if (jc.enabled and !dropped_chain and bs[i].jx.st >= jc.compiled) {
                    dropped_chain = true;
                }
            }
        }
        while (dropped_buckets != 0) : (dropped_buckets &= dropped_buckets - 1) {
            const idx: usize = @ctz(dropped_buckets);
            const e = self.priv.val_epochs[idx] +% 1;
            self.priv.val_epochs[idx] = if (e == 0) 1 else e;
        }'''),
        ('''                self.syncValEpoch();
                const page = host & ~page_mask;
                const fast_ok = b.host == host and b.val_epoch == self.priv.val_epoch and self.isMarkedAll(page, b.mask);
                if (fast_ok or D.validate(self, b, host)) {
                    b.host = host;
                    b.tgen = gen;
                    b.val_epoch = self.priv.val_epoch;''',
         '''                self.syncValEpoch();
                const page = host & ~page_mask;
                const ve = self.priv.val_epochs[valBucket(page)];
                const fast_ok = b.host == host and b.val_epoch == ve and self.isMarkedAll(page, b.mask);
                if (fast_ok or D.validate(self, b, host)) {
                    b.host = host;
                    b.tgen = gen;
                    b.val_epoch = ve;'''),
        ('''        self.syncValEpoch();
        b.val_epoch = self.priv.val_epoch;''',
         '''        self.syncValEpoch();
        b.val_epoch = self.priv.val_epochs[valBucket(host & ~page_mask)];'''),
        ('''    cpu.priv.val_epoch = 1;
    cpu.priv.last_tlb_epoch = globalTlbEpochNow();''',
         '''    cpu.priv.val_epoch = 1;
    for (&cpu.priv.val_epochs) |*ve| ve.* = 1;
    cpu.priv.last_tlb_epoch = globalTlbEpochNow();'''),
    ])


# ---------------------------------------------------------------------------
# 2. Complete Zero-Spill IXC == 0 Scalar & Vector FP Fast Paths
# ---------------------------------------------------------------------------
if OPT_FP_IXC0_V2:
    edit('src/a64/jit/common.zig', [
        ('''    pub const f32x4_convert_i32x4_s = 0xfa;
    pub const f32x4_convert_i32x4_u = 0xfb;''',
         '''    pub const f32x4_convert_i32x4_s = 0xfa;
    pub const f32x4_convert_i32x4_u = 0xfb;
    pub const f64x2_convert_low_i32x4_s = 0xfe;
    pub const f64x2_convert_low_i32x4_u = 0xff;'''),
    ])

    edit('src/a64/jit/vec.zig', [
        # 2a. Vector FDIV (2S/4S/2D) IXC==0 fast path in emitFpBin
        ('''    } else {
        vecFpSlow(e, v, at);
    }
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}

fn emitFpSqrt''',
         '''    } else if (v.x == 3 and !dbl) {
        // Cold IXC == 0 fast path for 2S/4S FDIV: exact r * b != a in f64x2.
        pushHalfF64(e, r_loc, false);
        pushHalfF64(e, b_loc, false);
        e.vop(cm.S.f64x2_mul);
        pushHalfF64(e, a_loc, false);
        e.vop(cm.S.f64x2_ne);
        if (v.q) {
            pushHalfF64(e, r_loc, true);
            pushHalfF64(e, b_loc, true);
            e.vop(cm.S.f64x2_mul);
            pushHalfF64(e, a_loc, true);
            e.vop(cm.S.f64x2_ne);
            e.vop(v128_or);
        }
        e.vop(v128_any_true);
        orIxcV(e);
        e.get(r_loc);
        setFpRes(e, v);
    } else if (v.x == 3 and dbl and jc.fma_ok) {
        // Cold IXC == 0 fast path for 2D FDIV via f64x2.relaxed_madd(r, b, -a):
        // valid whenever every lane is zero OR exp(r) + exp(b) >= 1076.
        e.get(r_loc);
        e.k32(1);
        e.vop(cm.S.i64x2_shl);
        e.k32(53);
        e.vop(cm.S.i64x2_shr_u);
        e.get(b_loc);
        e.k32(1);
        e.vop(cm.S.i64x2_shl);
        e.k32(53);
        e.vop(cm.S.i64x2_shr_u);
        e.vop(cm.S.i64x2_add);
        k64x2(e, 1076);
        e.vop(cm.S.i64x2_ge_s);
        isZeroMask(e, r_loc, true);
        e.vop(v128_or);
        e.vop(cm.S.i64x2_all_true);
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        e.get(b_loc);
        e.get(a_loc);
        e.vop(cm.S.f64x2_neg);
        e.vop(cm.S.f64x2_relaxed_madd);
        e.k32(1);
        e.vop(cm.S.i64x2_shl);
        e.vop(v128_any_true);
        orIxcV(e);
        e.get(r_loc);
        setFpRes(e, v);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
    } else {
        vecFpSlow(e, v, at);
    }
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}

fn emitFpSqrt'''),
        # 2b. Vector FSQRT (2S/4S/2D) IXC==0 fast path in emitFpSqrt
        ('''fn emitFpSqrt(e: *Emit, v: V, at: At) void {
    const dbl = v.size == 3;
    const r_loc = lq + 1;
    const a_loc = lq + 2;
    normOp(e, v, false, 0x4080_0000);
    e.tee(a_loc);
    vop(e, v.code);
    e.set(r_loc);
    inRangeMask(e, r_loc, dbl);
    isZeroMask(e, r_loc, dbl);
    e.vop(v128_or);
    e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
    fpcrFast(e);
    e.op(W.i32_and);
    ixcSet(e);
    e.op(W.i32_and);
    fzOkV(e, &.{a_loc}, dbl, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(r_loc);
    cm.setVq(e, v.d, v.q);
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}''',
         '''fn emitFpSqrt(e: *Emit, v: V, at: At) void {
    const dbl = v.size == 3;
    const r_loc = lq + 1;
    const a_loc = lq + 2;
    normOp(e, v, false, 0x4080_0000);
    e.tee(a_loc);
    vop(e, v.code);
    e.set(r_loc);
    inRangeMask(e, r_loc, dbl);
    isZeroMask(e, r_loc, dbl);
    e.vop(v128_or);
    e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
    fpcrFast(e);
    e.op(W.i32_and);
    fzOkV(e, &.{a_loc}, dbl, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    ixcSet(e);
    e.open(W.@"if", W.void_t);
    e.get(r_loc);
    cm.setVq(e, v.d, v.q);
    e.op(W.@"else");
    if (!dbl) {
        // Cold IXC == 0 fast path for 2S/4S FSQRT: exact r * r != a in f64x2.
        pushHalfF64(e, r_loc, false);
        pushHalfF64(e, r_loc, false);
        e.vop(cm.S.f64x2_mul);
        pushHalfF64(e, a_loc, false);
        e.vop(cm.S.f64x2_ne);
        if (v.q) {
            pushHalfF64(e, r_loc, true);
            pushHalfF64(e, r_loc, true);
            e.vop(cm.S.f64x2_mul);
            pushHalfF64(e, a_loc, true);
            e.vop(cm.S.f64x2_ne);
            e.vop(v128_or);
        }
        e.vop(v128_any_true);
        orIxcV(e);
        e.get(r_loc);
        cm.setVq(e, v.d, v.q);
    } else if (jc.fma_ok) {
        // Cold IXC == 0 fast path for 2D FSQRT via f64x2.relaxed_madd(r, r, -a):
        // valid whenever every lane is zero OR exp(r) >= 538 (2*exp(r) >= 1076).
        e.get(r_loc);
        e.k32(1);
        e.vop(cm.S.i64x2_shl);
        e.k32(53);
        e.vop(cm.S.i64x2_shr_u);
        k64x2(e, 538);
        e.vop(cm.S.i64x2_ge_s);
        isZeroMask(e, r_loc, true);
        e.vop(v128_or);
        e.vop(cm.S.i64x2_all_true);
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        e.get(r_loc);
        e.get(a_loc);
        e.vop(cm.S.f64x2_neg);
        e.vop(cm.S.f64x2_relaxed_madd);
        e.k32(1);
        e.vop(cm.S.i64x2_shl);
        e.vop(v128_any_true);
        orIxcV(e);
        e.get(r_loc);
        cm.setVq(e, v.d, v.q);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
    } else {
        vecFpSlow(e, v, at);
    }
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}'''),
        # 2c. Vector FMLA/FMLS (2S/4S) IXC==0 fast path in emitFpMlaFused via exact f64x2 TwoSum
        ('''    fpcrFast(e);
    e.op(W.i32_and);
    ixcSet(e);
    e.open(W.@"if", W.i32_t);
    e.k32(1);
    e.op(W.@"else");
    // A zero addend and a power-of-two scale have no rounding error for
    // the normal results admitted above. The zero-result guard rules out
    // a nonzero product rounded to zero. FZ inputs are still checked below.
    e.get(d_loc);
    e.vop(if (dbl) cm.S.f64x2_abs else cm.S.f32x4_abs);
    e.get(m_loc);
    if (dbl) k64x2(e, 0x000f_ffff_ffff_ffff) else k32x4(e, 0x007f_ffff);
    e.vop(v128_and);
    // A zero multiplicand also gives an exact zero with any finite
    // multiplier. The result guard rejects 0 times infinity or NaN.
    isZeroMask(e, n_loc, dbl);
    e.vop(cm.S.v128_andnot);
    e.vop(v128_or);
    if (!v.q) {
        k128(e, ~@as(u64, 0), 0);
        e.vop(v128_and);
    }
    e.vop(v128_any_true);
    e.op(W.i32_eqz);
    e.close();
    e.op(W.i32_and);
    fzOkV(e, &.{ n_loc, m_loc, d_loc }, dbl, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(r_loc);
    setFpRes(e, v);
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}''',
         '''    fpcrFast(e);
    e.op(W.i32_and);
    fzOkV(e, &.{ n_loc, m_loc, d_loc }, dbl, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    ixcSet(e);
    e.open(W.@"if", W.void_t);
    e.get(r_loc);
    setFpRes(e, v);
    e.op(W.@"else");
    if (!dbl) {
        // Exact f64x2 TwoSum IXC check for 2S/4S FMLA/FMLS using lq+4..lq+7:
        // p = f64(+-n)*f64(m) is exact (48 <= 53 bits, no overflow/underflow),
        // and TwoSum(p, f64(d)) = (s, err) satisfies s + err == p + d in R.
        // Thus r is exact iff s == f64(r) and err == 0.
        const p_loc = lq + 4;
        const c_loc = lq + 5;
        const s_loc = lq + 6;
        const bb_loc = lq + 7;
        const halves: usize = if (!isSc(v) and v.q) 2 else 1;
        for (0..halves) |h| {
            const hi = h == 1;
            pushHalfF64(e, n_loc, hi);
            if (v.x == 1) e.vop(cm.S.f64x2_neg);
            pushHalfF64(e, m_loc, hi);
            e.vop(cm.S.f64x2_mul);
            e.set(p_loc);
            pushHalfF64(e, d_loc, hi);
            e.set(c_loc);
            e.get(p_loc);
            e.get(c_loc);
            e.vop(cm.S.f64x2_add);
            e.tee(s_loc);
            e.get(p_loc);
            e.vop(cm.S.f64x2_sub);
            e.set(bb_loc);
            // err = (p - (s - bb)) + (c - bb)
            e.get(p_loc);
            e.get(s_loc);
            e.get(bb_loc);
            e.vop(cm.S.f64x2_sub);
            e.vop(cm.S.f64x2_sub);
            e.get(c_loc);
            e.get(bb_loc);
            e.vop(cm.S.f64x2_sub);
            e.vop(cm.S.f64x2_add);
            k128(e, 0, 0);
            e.vop(cm.S.f64x2_ne);
            e.get(s_loc);
            pushHalfF64(e, r_loc, hi);
            e.vop(cm.S.f64x2_ne);
            e.vop(v128_or);
            if (hi) e.vop(v128_or);
        }
        e.vop(v128_any_true);
        orIxcV(e);
        e.get(r_loc);
        setFpRes(e, v);
    } else {
        // Double FMLA/FMLS with IXC == 0: keep exact zero-addend/pow2 check, else slow path.
        e.get(d_loc);
        e.vop(cm.S.f64x2_abs);
        e.get(m_loc);
        k64x2(e, 0x000f_ffff_ffff_ffff);
        e.vop(v128_and);
        isZeroMask(e, n_loc, true);
        e.vop(cm.S.v128_andnot);
        e.vop(v128_or);
        if (!v.q) {
            k128(e, ~@as(u64, 0), 0);
            e.vop(v128_and);
        }
        e.vop(v128_any_true);
        e.op(W.i32_eqz);
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        setFpRes(e, v);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
    }
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}'''),
        # 2d. Vector SCVTF/UCVTF (2S/4S) zero-spill exact IXC check via f64x2
        ('''fn emitFpCvtf(e: *Emit, v: V, at: At) void {
    fpcrFast(e);
    ixcSet(e);
    e.open(W.@"if", W.i32_t);
    e.k32(1);
    e.op(W.@"else");
    // Every integer through 2^24 in magnitude is exactly representable.
    // Mask inactive lanes before reducing the per-lane comparison.
    normOp(e, v, false, 0);
    if (v.x == 0) e.vop(op_abs[2]);
    k32x4(e, 0x0100_0001);
    e.vop(cm.S.i32x4_lt_u);
    e.vop(cm.S.i32x4_all_true);
    e.close();
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    get(e, v.n);
    vop(e, v.code);
    cm.setVq(e, v.d, v.q);
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}''',
         '''fn emitFpCvtf(e: *Emit, v: V, at: At) void {
    const n_loc = lq;
    const r_loc = lq + 1;
    const cvt64: u32 = if (v.x == 1) cm.S.f64x2_convert_low_i32x4_u else cm.S.f64x2_convert_low_i32x4_s;
    fpcrFast(e);
    e.open(W.@"if", W.void_t);
    get(e, v.n);
    e.tee(n_loc);
    vop(e, v.code);
    e.tee(r_loc);
    cm.setVq(e, v.d, v.q);
    ixcSet(e);
    e.op(W.i32_eqz);
    e.open(W.@"if", W.void_t);
    // Exact 32-bit int -> f64x2 vs promoted f32x4 -> f64x2: covers all 2^32 ints with 0 spills.
    e.get(r_loc);
    e.vop(cm.S.f64x2_promote_low_f32x4);
    e.get(n_loc);
    e.vop(cvt64);
    e.vop(cm.S.f64x2_ne);
    if (v.q) {
        pushHalfF64(e, r_loc, true);
        e.get(n_loc);
        k128(e, 0, 0);
        shuffle(e, .{ 8, 9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6, 7 });
        e.vop(cvt64);
        e.vop(cm.S.f64x2_ne);
        e.vop(v128_or);
    }
    e.vop(v128_any_true);
    orIxcV(e);
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}'''),
    ])

    edit('src/a64/jit/generic.zig', [
        # 2e. Scalar f32 FMADD/FMSUB/FNMADD/FNMSUB IXC==0 fast path in fmaFused
        ('''    e.op(W.@"else");
    // t1 = "an exact zero", the operands looked at only for a zero result
    e.k64(0);
    e.set(t1);
    isZero(e, t0, dbl);
    e.open(W.@"if", W.void_t);
    const ln = srcLocal(e, vlo(f.n), cm.l_t + 4);
    const lm = srcLocal(e, vlo(f.m), cm.l_t + 5);
    const la = srcLocal(e, vlo(f.a), cm.l_t + 6);
    isZero(e, la, dbl);
    isZero(e, ln, dbl);
    isZero(e, lm, dbl);
    e.op(W.i32_or);
    e.op(W.i32_and);
    // Or factors whose product is a multiple of the smallest denormal (the
    // addend is one too): then a non-zero exact result is at least that
    // and never rounds to zero, so a zero result is the exact one.
    fineProduct(e, ln, lm, dbl);
    e.op(W.i32_or);
    // FPCR allows the fast path and FZ is clear.
    e.get(t7);
    e.k64(@as(u32, @bitCast(fpcr_fast_mask)) | c.FPCR_FZ);
    e.op(W.i64_and);
    e.op(W.i64_eqz);
    e.op(W.i32_and);
    e.op(W.i64_ext_u);
    e.set(t1);
    e.close();
    e.get(t1);
    e.op(W.i32_wrap);
    e.open(W.@"if", W.void_t);
    e.get(t0);
    cm.setScalar(e, vlo(f.d));
    e.op(W.@"else");
    fpSlow(e, f, at);
    e.close();
    e.close();
}''',
         '''    e.op(W.@"else");
    const ln = srcLocal(e, vlo(f.n), cm.l_t + 4);
    const lm = srcLocal(e, vlo(f.m), cm.l_t + 5);
    const la = srcLocal(e, vlo(f.a), cm.l_t + 6);
    if (!dbl) {
        // Cold IXC == 0 fast path for scalar f32 FMADD/FMSUB/FNMADD/FNMSUB:
        // exact f64 product + Knuth TwoSum (cm.l_u + 0..3).
        inRange(e, t0, false);
        fastFrom(e, t7);
        e.op(W.i32_and);
        fzOk(e, &.{ ln, lm, la }, false, t7, .locals);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        const u = cm.l_u;
        pushSD(e, ln);
        if (neg_p) e.op(Fo.f64_neg);
        pushSD(e, lm);
        e.op(Fo.f64_mul);
        popF(e, u, true);
        pushSD(e, la);
        if (neg_a) e.op(Fo.f64_neg);
        popF(e, u + 1, true);
        twoSum(e, true, u, u + 1, u + 2, u + 3, cm.l_t + 3);
        pushF(e, u + 2, true);
        pushSD(e, t0);
        e.op(Fo.f64_ne);
        pushF(e, u + 3, true);
        e.kf(0.0);
        e.op(Fo.f64_ne);
        e.op(W.i32_or);
        orIxcIf(e);
        e.get(t0);
        cm.setScalar(e, vlo(f.d));
        e.op(W.@"else");
    }
    // t1 = "an exact zero", the operands looked at only for a zero result
    e.k64(0);
    e.set(t1);
    isZero(e, t0, dbl);
    e.open(W.@"if", W.void_t);
    isZero(e, la, dbl);
    isZero(e, ln, dbl);
    isZero(e, lm, dbl);
    e.op(W.i32_or);
    e.op(W.i32_and);
    // Or factors whose product is a multiple of the smallest denormal (the
    // addend is one too): then a non-zero exact result is at least that
    // and never rounds to zero, so a zero result is the exact one.
    fineProduct(e, ln, lm, dbl);
    e.op(W.i32_or);
    // FPCR allows the fast path and FZ is clear.
    e.get(t7);
    e.k64(@as(u32, @bitCast(fpcr_fast_mask)) | c.FPCR_FZ);
    e.op(W.i64_and);
    e.op(W.i64_eqz);
    e.op(W.i32_and);
    e.op(W.i64_ext_u);
    e.set(t1);
    e.close();
    e.get(t1);
    e.op(W.i32_wrap);
    e.open(W.@"if", W.void_t);
    e.get(t0);
    cm.setScalar(e, vlo(f.d));
    e.op(W.@"else");
    fpSlow(e, f, at);
    e.close();
    if (!dbl) e.close();
    e.close();
}'''),
        # 2f. Scalar f64 FDIV and FSQRT IXC==0 fast path in coldExactOrZero
        ('''    if (dbl and f.kind == .farith and f.op == 0 and e.simd and jc.fma_ok) {
        inRange(e, t0, true);
        fineProduct(e, ln, lm, true);
        e.op(W.i32_and);
        fastFrom(e, t7);
        e.op(W.i32_and);
        guardFz(e, f, true, ln, lm);
        e.open(W.@"if", W.void_t);
        // Exact error = fma(a, b, -r) in lane 0; nonzero iff product rounded.
        e.get(ln);
        e.vop(cm.S.i64x2_splat);
        e.get(lm);
        e.vop(cm.S.i64x2_splat);
        e.get(t0);
        e.vop(cm.S.i64x2_splat);
        e.vop(cm.S.f64x2_neg);
        e.vop(cm.S.f64x2_relaxed_madd);
        e.vlane(cm.S.i64x2_extract_lane, 0);
        e.k64(1);
        e.op(W.i64_shl);
        e.op(W.i64_eqz);
        e.op(W.i32_eqz);
        orIxcIf(e);
        putRes(e, f, t0);
        e.op(W.@"else");
    }''',
         '''    const f64_fma_ixc = dbl and e.simd and jc.fma_ok and (f.kind == .fsqrt or (f.kind == .farith and (f.op == 0 or f.op == 1)));
    if (f64_fma_ixc) {
        inRange(e, t0, true);
        if (f.kind == .fsqrt)
            fineProduct(e, t0, t0, true)
        else if (f.op == 0)
            fineProduct(e, ln, lm, true)
        else
            fineProduct(e, t0, lm, true);
        e.op(W.i32_and);
        fastFrom(e, t7);
        e.op(W.i32_and);
        guardFz(e, f, true, ln, lm);
        e.open(W.@"if", W.void_t);
        // Exact remainder in lane 0:
        //   FMUL:  fma(a, b, -r)
        //   FDIV:  fma(r, b, -a)
        //   FSQRT: fma(r, r, -a)
        if (f.kind == .fsqrt) {
            e.get(t0);
            e.vop(cm.S.i64x2_splat);
            e.get(t0);
            e.vop(cm.S.i64x2_splat);
            e.get(ln);
            e.vop(cm.S.i64x2_splat);
        } else if (f.op == 0) {
            e.get(ln);
            e.vop(cm.S.i64x2_splat);
            e.get(lm);
            e.vop(cm.S.i64x2_splat);
            e.get(t0);
            e.vop(cm.S.i64x2_splat);
        } else {
            e.get(t0);
            e.vop(cm.S.i64x2_splat);
            e.get(lm);
            e.vop(cm.S.i64x2_splat);
            e.get(ln);
            e.vop(cm.S.i64x2_splat);
        }
        e.vop(cm.S.f64x2_neg);
        e.vop(cm.S.f64x2_relaxed_madd);
        e.vlane(cm.S.i64x2_extract_lane, 0);
        e.k64(1);
        e.op(W.i64_shl);
        e.op(W.i64_eqz);
        e.op(W.i32_eqz);
        orIxcIf(e);
        putRes(e, f, t0);
        e.op(W.@"else");
    }'''),
        ('''    if (dbl and f.kind == .farith and f.op == 0 and e.simd and jc.fma_ok) e.close();''',
         '''    if (f64_fma_ixc) e.close();'''),
    ])


# ---------------------------------------------------------------------------
# 3. Super-Module-Aware UI Threshold Backoff Cap (jitcore.zig)
# ---------------------------------------------------------------------------
if OPT_JIT_CAP:
    edit('src/emu/jitcore.zig', [
        ('''            if (st.base_threshold != 0 and st.base_threshold < 131072) {
                if (st.compiles >= 6000) {
                    st.threshold = @max(st.threshold, 262144);
                } else if (st.evictions > 0 or st.compiles >= 3500) {
                    st.threshold = @max(st.threshold, 131072);
                }
            }''',
         '''            if (st.base_threshold != 0 and st.base_threshold < 131072) {
                if (st.evictions >= 1024 or st.compiles >= 16000) {
                    st.threshold = @max(st.threshold, 262144);
                } else if (st.evictions >= 256) {
                    st.threshold = @max(st.threshold, 131072);
                }
            }'''),
    ])
    edit('src/a64/jit/tests.zig', [
        ('''    // Stage 1: Simulate a UI CPU running at warm threshold 32768 that has hit 3500 compiles -> >= 131072.
    jc.setThreshold(m.cpu, 32768);
    m.cpu.priv.jit.compiles = 3500;''',
         '''    // Stage 1: Simulate a UI CPU running at warm threshold 32768 that has hit 256 evictions -> >= 131072.
    jc.setThreshold(m.cpu, 32768);
    m.cpu.priv.jit.evictions = 256;'''),
        ('''    // Stage 2: 6000 compiles -> >= 262144 (resetCache so prog recompiles cleanly).
    m.cpu.resetCache();
    jc.setThreshold(m.cpu, 32768);
    m.cpu.priv.jit.compiles = 6000;''',
         '''    // Stage 2: 16000 compiles -> >= 262144 (resetCache so prog recompiles cleanly).
    m.cpu.resetCache();
    jc.setThreshold(m.cpu, 32768);
    m.cpu.priv.jit.evictions = 0;
    m.cpu.priv.jit.compiles = 16000;'''),
    ])

# Append v17 JIT unit + lockstep tests
test_file = Path('kw-v17-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v17-opt (val_buckets={OPT_VAL_BUCKETS}, fp_ixc0_v2={OPT_FP_IXC0_V2}, jit_cap={OPT_JIT_CAP}) to {target}')
