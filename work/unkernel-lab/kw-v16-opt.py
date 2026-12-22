# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v16 ARM64 JIT, SIMD128 QARMA-64 PAuth, Zero-Spill IXC==0 FP, FP16 FMLA
& Decoupled Super-Page Batching layered cleanly on top of kw-v15-opt:

1. Wasm SIMD128 Kernel Core + Bit-Exact Vectorized QARMA-64 PAuth (KW_V16_SIMD_CORE=1, KW_V16_PAUTH=1):
   - Enables `.simd128` on `wasm64` `libkwemu` in `build.zig` (100% portable across
     x86_64 and ARM64 desktop browsers and Node 24).
   - Vectorizes genuine 5-round QARMA-64 `computePac()` in `src/a64/pauth.zig` using
     `@Vector(16, u8)` (1 nibble per lane): 0 memory table lookups, 1-op `i8x16.shuffle`
     permutations, compact bitsliced S-boxes, and vector MixColumns/TweakUpdate —
     bit-exact against `computePacScalar()` across 1,000+ random vectors.
   - Adds zero-spill `jitPacga` (`0x9ac0_3000`, APGAKey_EL1) and `jitPauth` (`callTable`
     helpers taking `(cpu, val, mod, spec) -> u64` with ZERO `kw_regs` spill/reload).
   - Eliminates `preGuard()` op-0 interpreter bailouts when `jc.table_ok` is true:
     active-key `arm64e` blocks containing `PACIBSP`/`AUTIBSP`/`PAC*`/`AUT*`/`RETAA`/
     `RETAB`/`BRAA*`/`BLRAA*`/`LDRAA`/`LDRAB` stay in compiled Wasm and direct `chainOut`
     with a single inline `pac_enabled` check.

2. Zero-Spill `IXC == 0` FP16/FP32/FP64 Fast Paths (KW_V16_FP_IXC0=1):
   - Scalar `f64 FMUL`/`FNMUL` (`generic.zig:coldExactOrZero`): uses `f64x2.relaxed_madd`
     (when `jc.fma_ok` & `fineProduct`) to detect exact vs inexact without spilling to `jitFp`.
   - Scalar `FCVT Hd, Sn` / `FCVT Hd, Dn` (`generic.zig:emitFcvt16`) and Vector
     `FCVTN`/`FCVTN2` `4S -> 4H` (`vec.zig:emitFpCvtn`): remove `IXC == 1` & `FZ == 0`
     gates (normal `exp` range cannot be denormal) and set `IXC` inline from cut bits.
   - Vector `FADD`/`FSUB`/`FABD`/`FADDP` (`2S`/`4S`/`2D`) and `FMUL` (`2S`/`4S` via `f64x2`,
     `2D` via `f64x2.relaxed_madd`) (`vec.zig:emitFpBin`): eliminates continuous `jitFp`
     spills on exact UIKit/CoreGraphics integer coordinates when `FPSR.IXC == 0`.
   - Vector `FCVTZS`/`FCVTZU` (`2S`/`4S`) (`vec.zig:emitFpCvtz`): removes `ixcSet` gate
     and sets `IXC` inline via `f32x4.trunc(a) != a`.

3. Inline Vector FP16 `FMLA`/`FMLS` (`.4H`/`.8H`, `FEAT_ASIMDHP`) (KW_V16_FP16_MLA=1):
   - Adds `.fp_mla16` to `vec.zig` reusing `h4ToF32x4` + `f32x4.relaxed_{madd,nmadd}` +
     `f32x4ToH4` with exact midpoint-tie rejection `(t_abs & 0x1fff) != 0x1000` so double
     rounding is mathematically impossible.

4. Decoupled Super-Page Batching (`compilePage`) (KW_V16_PAGE_FIX=1):
   - Removes `jc.bumpPageVer(self)` from `kwemu.zig:bumpValEpoch()` so `flush_tlb_mm`
     never wipes `page_done_tag` (fixing the v15 Ab2 compile storm); bumps `page_ver`
     only on `resetCache`, `retireAll`, `icInvalidate`, and `setPageHeat`.
   - Expands `page_done_tag`/`page_done_ver` to 4096 entries (1:1 with `page_heat[4096]`),
     raises `buf_size` to `65024` bytes (fits in `u16`), and caps `gatherPageBatch` at
     `page_batch_members = 24` while keeping normal `tier1_members = 16`.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v15-opt.py', str(target)], check=True)

OPT_SIMD_CORE = os.environ.get('KW_V16_SIMD_CORE', '1') == '1'
OPT_PAUTH = os.environ.get('KW_V16_PAUTH', '1') == '1'
OPT_FP_IXC0 = os.environ.get('KW_V16_FP_IXC0', '1') == '1'
OPT_FP16_MLA = os.environ.get('KW_V16_FP16_MLA', '1') == '1'
OPT_PAGE_FIX = os.environ.get('KW_V16_PAGE_FIX', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. Enable .simd128 on wasm64 libkwemu in build.zig + wasm-opt --enable-simd
# ---------------------------------------------------------------------------
if OPT_SIMD_CORE:
    edit('build.zig', [
        ('''        .cpu_features_add = std.Target.wasm.featureSet(if (atomics)
            &.{ .bulk_memory, .sign_ext, .nontrapping_fptoint, .mutable_globals, .atomics }
        else
            &.{ .bulk_memory, .sign_ext, .nontrapping_fptoint, .mutable_globals }),''',
         '''        .cpu_features_add = std.Target.wasm.featureSet(if (atomics)
            &.{ .bulk_memory, .sign_ext, .nontrapping_fptoint, .mutable_globals, .simd128, .atomics }
        else
            &.{ .bulk_memory, .sign_ext, .nontrapping_fptoint, .mutable_globals, .simd128 }),'''),
    ])
    edit('test/a64-test.mjs', [
        ('''"--enable-mutable-globals", "--enable-threads", "--memory64-lowering"''',
         '''"--enable-mutable-globals", "--enable-threads", "--enable-simd", "--memory64-lowering"'''),
    ])
    edit('kernel/build.sh', [
        ('''"$wasm_opt" "$k/vmlinux" -g --memory64-lowering --table64-lowering -O2 -o "$k/vmlinux32.wasm.tmp"''',
         '''"$wasm_opt" "$k/vmlinux" -g --enable-simd --memory64-lowering --table64-lowering -O2 -o "$k/vmlinux32.wasm.tmp"'''),
    ])


# ---------------------------------------------------------------------------
# 2. Vectorized Bit-Exact QARMA-64 + Zero-Spill PACGA & Active-Key PAuth JIT
# ---------------------------------------------------------------------------
if OPT_PAUTH:
    edit('src/a64/pauth.zig', [
        ('''const std = @import("std");
const c = @import("common.zig");''',
         '''const std = @import("std");
const c = @import("common.zig");
const kwemu = @import("../emu/kwemu.zig");'''),
        ('''/// Sign `val` with `mod` under `key`.
pub fn addPac(s: c.St, val: u64, mod: u64, key: Key, is_data: bool) u64 {
    if (!keyEnabled(s, key)) return val;
    const ext = (val >> 55) & 1 != 0;
    const top_ext: u64 = if (ext) 0xffff_0000_0000_0000 else 0;
    const stripped = strip(val, is_data);
    const bad = if (is_data)
        ((val ^ top_ext) & 0x007f_0000_0000_0000) != 0
    else
        ((val ^ top_ext) & 0xffff_0000_0000_0000) != 0;
    const ext_val = (val & 0x0000_ffff_ffff_ffff) | top_ext;
    const k = keyPair(s, key);
    const pac = computePac(ext_val, mod, k[0], k[1]);
    var res = if (is_data)
        (stripped & 0xff80_ffff_ffff_ffff) | (pac & 0x007f_0000_0000_0000)
    else
        (stripped & 0x0080_ffff_ffff_ffff) | (pac & 0xff7f_0000_0000_0000);
    if (bad) res ^= @as(u64, 1) << 54;
    return res;
}

/// Authenticate `val` with `mod` under `key`.
pub fn authPac(s: c.St, val: u64, mod: u64, key: Key, is_data: bool) u64 {
    if (!keyEnabled(s, key)) return val;
    const ext = (val >> 55) & 1 != 0;
    const top_ext: u64 = if (ext) 0xffff_0000_0000_0000 else 0;
    const stripped = strip(val, is_data);
    const ext_val = (val & 0x0000_ffff_ffff_ffff) | top_ext;
    const k = keyPair(s, key);
    const pac = computePac(ext_val, mod, k[0], k[1]);
    const mask: u64 = if (is_data) 0x007f_0000_0000_0000 else 0xff7f_0000_0000_0000;
    if ((val & mask) == (pac & mask)) return stripped;
    // Authentication failed: place error code (01 for A keys, 10 for B keys) in bits 54..53.
    const err_code: u64 = if (key == .ia or key == .da) 1 else 2;
    return (stripped & ~(@as(u64, 3) << 53)) | (err_code << 53);
}''',
         '''/// Sign `val` with `mod` under raw 128-bit key `(k0, k1)`.
pub fn addPacRaw(val: u64, mod: u64, is_data: bool, k0: u64, k1: u64) u64 {
    const ext = (val >> 55) & 1 != 0;
    const top_ext: u64 = if (ext) 0xffff_0000_0000_0000 else 0;
    const stripped = strip(val, is_data);
    const bad = if (is_data)
        ((val ^ top_ext) & 0x007f_0000_0000_0000) != 0
    else
        ((val ^ top_ext) & 0xffff_0000_0000_0000) != 0;
    const ext_val = (val & 0x0000_ffff_ffff_ffff) | top_ext;
    const pac = computePac(ext_val, mod, k0, k1);
    var res = if (is_data)
        (stripped & 0xff80_ffff_ffff_ffff) | (pac & 0x007f_0000_0000_0000)
    else
        (stripped & 0x0080_ffff_ffff_ffff) | (pac & 0xff7f_0000_0000_0000);
    if (bad) res ^= @as(u64, 1) << 54;
    return res;
}

/// Authenticate `val` with `mod` under raw 128-bit key `(k0, k1)`.
pub fn authPacRaw(val: u64, mod: u64, key: Key, is_data: bool, k0: u64, k1: u64) u64 {
    const ext = (val >> 55) & 1 != 0;
    const top_ext: u64 = if (ext) 0xffff_0000_0000_0000 else 0;
    const stripped = strip(val, is_data);
    const ext_val = (val & 0x0000_ffff_ffff_ffff) | top_ext;
    const pac = computePac(ext_val, mod, k0, k1);
    const mask: u64 = if (is_data) 0x007f_0000_0000_0000 else 0xff7f_0000_0000_0000;
    if ((val & mask) == (pac & mask)) return stripped;
    // Authentication failed: place error code (01 for A keys, 10 for B keys) in bits 54..53.
    const err_code: u64 = if (key == .ia or key == .da) 1 else 2;
    return (stripped & ~(@as(u64, 3) << 53)) | (err_code << 53);
}

/// Sign `val` with `mod` under `key`.
pub fn addPac(s: c.St, val: u64, mod: u64, key: Key, is_data: bool) u64 {
    if (!keyEnabled(s, key)) return val;
    const k = keyPair(s, key);
    return addPacRaw(val, mod, is_data, k[0], k[1]);
}

/// Authenticate `val` with `mod` under `key`.
pub fn authPac(s: c.St, val: u64, mod: u64, key: Key, is_data: bool) u64 {
    if (!keyEnabled(s, key)) return val;
    const k = keyPair(s, key);
    return authPacRaw(val, mod, key, is_data, k[0], k[1]);
}

/// Zero-spill JIT table helper for PACGA Xd, Xn, Xm (always active, APGAKey_EL1).
pub fn jitPacga(cpu_ptr: u64, val: u64, mod: u64, _: u64) callconv(.c) u64 {
    const cpu: *kwemu.Cpu = @ptrFromInt(@as(usize, @intCast(cpu_ptr)));
    const k = &cpu.priv.a64.pac_keys;
    return computePac(val, mod, k[8], k[9]) & 0xffff_ffff_0000_0000;
}

/// Zero-spill JIT table helper for active-key PAuth add/auth.
/// `spec`: bits 1..0 = Key (0=IA,1=IB,2=DA,3=DB), bit 2 = is_data, bit 3 = is_auth.
pub fn jitPauth(cpu_ptr: u64, val: u64, mod: u64, spec: u64) callconv(.c) u64 {
    const cpu: *kwemu.Cpu = @ptrFromInt(@as(usize, @intCast(cpu_ptr)));
    const key: Key = @enumFromInt(@as(u2, @truncate(spec)));
    const is_data = (spec & 4) != 0;
    const is_auth = (spec & 8) != 0;
    const base: usize = @as(usize, @intFromEnum(key)) * 2;
    const k0 = cpu.priv.a64.pac_keys[base];
    const k1 = cpu.priv.a64.pac_keys[base + 1];
    return if (is_auth)
        authPacRaw(val, mod, key, is_data, k0, k1)
    else
        addPacRaw(val, mod, is_data, k0, k1);
}'''),
        ('''pub fn computePac(data: u64, modifier: u64, key0: u64, key1: u64) u64 {''',
         '''/// Scalar reference QARMA-64 (5 rounds, Arm ARM ComputePAC), kept as oracle.
pub fn computePacScalar(data: u64, modifier: u64, key0: u64, key1: u64) u64 {'''),
        ('''    return s ^ w1;
}

/// DP 1-source PAuth (opcode2 = 1): PAC*, AUT*, XPACI, XPACD.''',
         '''    return s ^ w1;
}

// ---- SIMD128 nibble-per-lane QARMA-64 (0 memory lookups, 1-op shuffles) -------

const V16 = @Vector(16, u8);
const v_ones: V16 = @splat(1);
const v_nmask: V16 = @splat(0x0f);
const v_hi3: V16 = @splat(0x0e);

const v_perm = [16]i32{ 0, 11, 6, 13, 10, 1, 12, 7, 5, 14, 3, 8, 15, 4, 9, 2 };
const v_inv_perm = [16]i32{ 0, 5, 15, 10, 13, 8, 2, 7, 11, 14, 4, 1, 6, 3, 9, 12 };
const v_tweak_perm = [16]i32{ 6, 5, 14, 15, 0, 1, 2, 3, 7, 12, 13, 4, 8, 9, 10, 11 };
const v_tweak_inv_perm = [16]i32{ 4, 5, 6, 7, 11, 1, 0, 8, 12, 13, 14, 15, 9, 10, 2, 3 };
const v_mix_a = [16]i32{ 12, 13, 14, 15, 8, 9, 10, 11, 12, 13, 14, 15, 8, 9, 10, 11 };
const v_mix_b = [16]i32{ 8, 9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6, 7 };
const v_mix_c = [16]i32{ 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3 };
const v_lfsr_sel: @Vector(16, bool) = .{
    true,  true,  false, true,  true,  false, false, false,
    true,  false, false, true,  false, true,  false, false,
};

inline fn unpackV16(x: u64) V16 {
    const bytes: @Vector(8, u8) = @bitCast(x);
    const lo = bytes & @as(@Vector(8, u8), @splat(0x0f));
    const hi = bytes >> @as(@Vector(8, u3), @splat(4));
    return @shuffle(u8, lo, hi, [16]i32{
        0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -6, 6, -7, 7, -8,
    });
}

inline fn packV16(v: V16) u64 {
    const lo = @shuffle(u8, v, undefined, [8]i32{ 0, 2, 4, 6, 8, 10, 12, 14 });
    const hi = @shuffle(u8, v, undefined, [8]i32{ 1, 3, 5, 7, 9, 11, 13, 15 });
    const bytes: @Vector(8, u8) = lo | (hi << @as(@Vector(8, u3), @splat(4)));
    return @bitCast(bytes);
}

const v_rc: [6]V16 = blk: {
    var out: [6]V16 = undefined;
    for (0..6) |idx| {
        var row: [16]u8 = undefined;
        for (0..16) |i| row[i] = @truncate((rc[idx] >> @intCast(4 * i)) & 0xf);
        out[idx] = row;
    }
    break :blk out;
};

inline fn subCellsV16Fwd(v: V16) V16 {
    const x0 = v & v_ones;
    const x1 = (v >> @as(@Vector(16, u3), @splat(1))) & v_ones;
    const x2 = (v >> @as(@Vector(16, u3), @splat(2))) & v_ones;
    const x3 = (v >> @as(@Vector(16, u3), @splat(3))) & v_ones;
    const nx0 = x0 ^ v_ones;
    const nx1 = x1 ^ v_ones;
    const t0 = x2 ^ x3;
    const t1 = x0 ^ x2;
    const y0 = nx0 ^ x1 ^ x2 ^ (nx1 & ((x0 & t0) ^ (x2 & x3)));
    const y1 = v_ones ^ x1 ^ x2 ^ (x1 & t1) ^ ((x0 & x3) & (x1 ^ x2));
    const y2 = t1 ^ (x1 & (x2 ^ (x3 & (t1 ^ v_ones))));
    const y3 = nx0 ^ x3 ^ (x0 & (x1 | x3)) ^ (x2 & x3 & (nx0 ^ x1));
    return y0 | (y1 << @as(@Vector(16, u3), @splat(1))) | (y2 << @as(@Vector(16, u3), @splat(2))) | (y3 << @as(@Vector(16, u3), @splat(3)));
}

inline fn subCellsV16Inv(v: V16) V16 {
    const x0 = v & v_ones;
    const x1 = (v >> @as(@Vector(16, u3), @splat(1))) & v_ones;
    const x2 = (v >> @as(@Vector(16, u3), @splat(2))) & v_ones;
    const x3 = (v >> @as(@Vector(16, u3), @splat(3))) & v_ones;
    const nx0 = x0 ^ v_ones;
    const nx1 = x1 ^ v_ones;
    const nx2 = x2 ^ v_ones;
    const x23 = x2 ^ x3;
    const x01 = x0 ^ x1;
    const y0 = nx0 ^ x23 ^ (x1 & x23 & nx0) ^ (x3 & (x0 ^ (x2 & nx1)));
    const y1 = x0 ^ x23 ^ (x0 & (x1 ^ (x2 | x3))) ^ (x1 & x2 & nx0);
    const y2 = v_ones ^ x23 ^ (x0 & x1 & nx2) ^ (x3 & ((x0 | x1) ^ (x2 & x01)));
    const y3 = x01 ^ x2 ^ (x0 & (x1 ^ x23)) ^ (x2 & x3 & nx1);
    return y0 | (y1 << @as(@Vector(16, u3), @splat(1))) | (y2 << @as(@Vector(16, u3), @splat(2))) | (y3 << @as(@Vector(16, u3), @splat(3)));
}

inline fn mixColsV16(v: V16) V16 {
    const v1 = ((v << @as(@Vector(16, u3), @splat(1))) | (v >> @as(@Vector(16, u3), @splat(3)))) & v_nmask;
    const v2 = ((v << @as(@Vector(16, u3), @splat(2))) | (v >> @as(@Vector(16, u3), @splat(2)))) & v_nmask;
    const a = @shuffle(u8, v1, undefined, v_mix_a);
    const b = @shuffle(u8, v2, undefined, v_mix_b);
    const d = @shuffle(u8, v1, undefined, v_mix_c);
    return a ^ b ^ d;
}

inline fn tweakUpdateV16(t: V16) V16 {
    const p = @shuffle(u8, t, undefined, v_tweak_perm);
    const shr1 = p >> @as(@Vector(16, u3), @splat(1));
    const lfsr = (((p ^ shr1) & v_ones) << @as(@Vector(16, u3), @splat(3))) | shr1;
    return @select(u8, v_lfsr_sel, lfsr, p);
}

inline fn tweakInvUpdateV16(t: V16) V16 {
    const lfsr = ((t << @as(@Vector(16, u3), @splat(1))) & v_hi3) | (((t >> @as(@Vector(16, u3), @splat(3))) ^ t) & v_ones);
    const u = @select(u8, v_lfsr_sel, lfsr, t);
    return @shuffle(u8, u, undefined, v_tweak_inv_perm);
}

pub fn computePac(data: u64, modifier: u64, key0: u64, key1: u64) u64 {
    const w0 = unpackV16(key0);
    const w1 = unpackV16(((key0 >> 1) | (key0 << 63)) ^ (key0 >> 63));
    const k0 = unpackV16(key1);
    const k1 = unpackV16(key1 ^ alpha);
    var s = unpackV16(data) ^ w0;
    var t = unpackV16(modifier);
    inline for (0..5) |i| {
        s ^= k0 ^ t ^ v_rc[i];
        if (i != 0) s = mixColsV16(@shuffle(u8, s, undefined, v_perm));
        s = subCellsV16Fwd(s);
        t = tweakUpdateV16(t);
    }
    s ^= k0 ^ t ^ v_rc[5];
    s = @shuffle(u8, s, undefined, v_perm);
    s = subCellsV16Fwd(s);
    s = mixColsV16(s);
    s = subCellsV16Inv(s);
    s = @shuffle(u8, s, undefined, v_inv_perm);
    s ^= k1 ^ t ^ v_rc[5];
    inline for (0..5) |j| {
        const i = 4 - j;
        t = tweakInvUpdateV16(t);
        s = subCellsV16Inv(s);
        if (i != 0) s = @shuffle(u8, mixColsV16(s), undefined, v_inv_perm);
        s ^= k1 ^ t ^ v_rc[i];
    }
    return packV16(s ^ w1);
}

/// DP 1-source PAuth (opcode2 = 1): PAC*, AUT*, XPACI, XPACD.'''),
    ])

    # Zero-spill active PAuth hints in alu.zig (.nop with o.d != 0)
    edit('src/a64/jit/alu.zig', [
        ('''const ops = @import("../ops.zig");''',
         '''const common = @import("../common.zig");
const ops = @import("../ops.zig");
const state = @import("../state.zig");
const pauth = @import("../pauth.zig");
const kwemu = @import("../../emu/kwemu.zig");'''),
        ('''        .nop => .{ .pauth_mask = o.d },''',
         '''        .nop => blk: {
            if (o.d == 0) break :blk .{};
            if (!jc.table_ok) break :blk .{ .pauth_mask = o.d };
            const raw: u32 = @truncate(o.imm);
            const crm = (raw >> 8) & 15;
            const pauth_op2 = (raw >> 5) & 7;
            const vr: u8 = if (crm == 1) 17 else 30;
            const mr: u8 = if (crm == 1) 16 else if ((pauth_op2 & 1) != 0) 31 else 32;
            var u = cm.rd(vr).with(cm.wr(vr));
            if (mr < 32) u = u.with(cm.rd(mr));
            break :blk u;
        },'''),
        ('''        .nop => {},''',
         '''        .nop => {
            if (o.d != 0 and e.table and (e.cpu().priv.a64.isa & common.featureBit(.paca) != 0)) {
                const raw: u32 = @truncate(o.imm);
                const crm = (raw >> 8) & 15;
                const pauth_op2 = (raw >> 5) & 7;
                const vr: u8 = if (crm == 1) 17 else 30;
                const mr: u8 = if (crm == 1) 16 else if ((pauth_op2 & 1) != 0) 31 else 32;
                const spec: u64 = (@as(u64, (pauth_op2 >> 2) & 1) << 3) | ((pauth_op2 >> 1) & 1);
                const pac_off = jc.priv_off + @offsetOf(@FieldType(kwemu.Cpu, "priv"), "a64") + @offsetOf(state.Priv, "pac_enabled");
                e.get(jc.l_cpu);
                e.addr();
                e.mem(W.i32_load, 2, pac_off);
                e.k32(o.d);
                e.op(W.i32_and);
                e.open(W.@"if", W.void_t);
                e.get(jc.l_cpu);
                cm.get(e, vr);
                if (mr == 32) e.k64(0) else cm.get(e, mr);
                e.k64(spec);
                e.callTable(@intFromPtr(&pauth.jitPauth));
                cm.set(e, vr);
                e.close();
            }
        },'''),
    ])

    # Zero-spill PACGA + active-key pauth_nop / pauth_br / ldraa in generic.zig
    edit('src/a64/jit/generic.zig', [
        ('''const opexec = @import("../opexec.zig");''',
         '''const opexec = @import("../opexec.zig");
const pauth = @import("../pauth.zig");'''),
        ('''    /// LDRAA/LDRAB (keys disabled -> plain 64-bit load; h = key bit, q = writeback, k = signed offset)
    ldraa,
};''',
         '''    /// LDRAA/LDRAB (h = key bit, op = pauth spec, q = writeback, k = signed offset)
    ldraa,
    /// PACGA Xd, Xn, Xm (always active, APGAKey_EL1; zero-spill callTable to pauth.jitPacga)
    pacga,
};'''),
        ('''    // FEAT_PAuth: XPACLRI (hint), PAC*/AUT*/XPACI/XPACD, RETAA/RETAB/BRAA*/BLRAA*, LDRAA/LDRAB
    if (raw == 0xd503_20ff) return .{ .kind = .xpac, .d = 30, .q = false };
    if (raw & 0xffff_0000 == 0xdac1_0000) {
        const opc = bits(raw, 15, 10);
        if (opc <= 7) return .{ .kind = .pauth_nop, .h = @as(u8, 1) << @intCast(opc & 3) };
        if (opc <= 15 and n == 31) return .{ .kind = .pauth_nop, .h = @as(u8, 1) << @intCast(opc & 3) };
        if (opc == 16 and n == 31) return .{ .kind = .xpac, .d = d, .q = false };
        if (opc == 17 and n == 31) return .{ .kind = .xpac, .d = d, .q = true };
    }
    if (raw == 0xd65f_0bff or raw == 0xd65f_0fff) {
        return .{ .kind = .pauth_br, .n = 30, .h = if (raw & (1 << 10) != 0) 2 else 1, .q = false };
    }
    if (raw & 0xfedf_f800 == 0xd61f_0800) {
        const z = raw & (1 << 24) != 0;
        if (z or d == 31) {
            return .{ .kind = .pauth_br, .n = n, .h = if (raw & (1 << 10) != 0) 2 else 1, .q = raw & (1 << 21) != 0 };
        }
    }
    if (raw & 0xff20_0400 == 0xf820_0400) {
        const sbit: u64 = (raw >> 22) & 1;
        const imm9: u64 = bits(raw, 20, 12);
        const off = c.sextN((sbit << 9) | imm9, 10) << 3;
        return .{ .kind = .ldraa, .d = d, .n = n, .h = if (raw & (1 << 23) != 0) 8 else 4, .q = raw & (1 << 11) != 0, .k = off };
    }''',
         '''    // FEAT_PAuth: PACGA, XPACLRI (hint), PAC*/AUT*/XPACI/XPACD, RETAA/RETAB/BRAA*/BLRAA*, LDRAA/LDRAB
    if (jc.table_ok and raw & 0xffe0_fc00 == 0x9ac0_3000) {
        return .{ .kind = .pacga, .d = d, .n = n, .m = m };
    }
    if (raw == 0xd503_20ff) return .{ .kind = .xpac, .d = 30, .q = false };
    if (raw & 0xffff_0000 == 0xdac1_0000) {
        const opc = bits(raw, 15, 10);
        const spec: u8 = @intCast(((opc & 4) << 1) | ((opc & 2) << 1) | (opc & 3));
        if (opc <= 7) return .{ .kind = .pauth_nop, .d = d, .a = n, .h = @as(u8, 1) << @intCast(opc & 3), .op = spec };
        if (opc <= 15 and n == 31) return .{ .kind = .pauth_nop, .d = d, .a = 32, .h = @as(u8, 1) << @intCast(opc & 3), .op = spec };
        if (opc == 16 and n == 31) return .{ .kind = .xpac, .d = d, .q = false };
        if (opc == 17 and n == 31) return .{ .kind = .xpac, .d = d, .q = true };
    }
    if (raw == 0xd65f_0bff or raw == 0xd65f_0fff) {
        const is_b = raw & (1 << 10) != 0;
        return .{ .kind = .pauth_br, .n = 30, .a = 31, .h = if (is_b) 2 else 1, .op = if (is_b) 9 else 8, .q = false };
    }
    if (raw & 0xfedf_f800 == 0xd61f_0800) {
        const z = raw & (1 << 24) != 0;
        if (z or d == 31) {
            const is_b = raw & (1 << 10) != 0;
            return .{ .kind = .pauth_br, .n = n, .a = if (z) d else 32, .h = if (is_b) 2 else 1, .op = if (is_b) 9 else 8, .q = raw & (1 << 21) != 0 };
        }
    }
    if (raw & 0xff20_0400 == 0xf820_0400) {
        const sbit: u64 = (raw >> 22) & 1;
        const imm9: u64 = bits(raw, 20, 12);
        const off = c.sextN((sbit << 9) | imm9, 10) << 3;
        const is_b = raw & (1 << 23) != 0;
        return .{ .kind = .ldraa, .d = d, .n = n, .h = if (is_b) 8 else 4, .op = if (is_b) 15 else 14, .q = raw & (1 << 11) != 0, .k = off };
    }'''),
        ('''        .pauth_nop, .xpac, .pauth_br, .ldraa => c.implemented & c.featureBit(.paca) != 0 and e.cpu().priv.a64.isa & c.featureBit(.paca) != 0,''',
         '''        .pauth_nop, .xpac, .pauth_br, .ldraa => c.implemented & c.featureBit(.paca) != 0 and e.cpu().priv.a64.isa & c.featureBit(.paca) != 0,
        .pacga => e.table and c.implemented & c.featureBit(.pacg) != 0 and e.cpu().priv.a64.isa & c.featureBit(.pacg) != 0,'''),
        ('''        .pauth_nop => .{ .pauth_mask = f.h },
        .xpac => cm.rd(xs(f.d)).with(cm.wr(xs(f.d))),
        .pauth_br => cm.rd(xs(f.n)).with(if (f.q) cm.wr(30) else Use{}).with(.{ .pauth_mask = f.h }),
        .ldraa => cm.rd(f.n).with(cm.wr(xs(f.d))).with(if (f.q) cm.wr(f.n) else Use{}).with(.{ .pauth_mask = f.h }),''',
         '''        .pauth_nop => if (jc.table_ok) blk: {
            var u = cm.rd(xs(f.d)).with(cm.wr(xs(f.d)));
            if (f.a < 32) u = u.with(cm.rd(f.a));
            break :blk u;
        } else .{ .pauth_mask = f.h },
        .xpac => cm.rd(xs(f.d)).with(cm.wr(xs(f.d))),
        .pauth_br => if (jc.table_ok) blk: {
            var u = cm.rd(xs(f.n)).with(if (f.q) cm.wr(30) else Use{});
            if (f.a < 32) u = u.with(cm.rd(f.a));
            break :blk u;
        } else cm.rd(xs(f.n)).with(if (f.q) cm.wr(30) else Use{}).with(.{ .pauth_mask = f.h }),
        .ldraa => cm.rd(f.n).with(cm.wr(xs(f.d))).with(if (f.q) cm.wr(f.n) else Use{}).with(if (jc.table_ok) Use{} else .{ .pauth_mask = f.h }),
        .pacga => cm.rd(xs(f.n)).with(cm.rd(f.m)).with(cm.wr(xs(f.d))),'''),
        ('''        .pauth_nop => {},''',
         '''        .pacga => {
            e.get(jc.l_cpu);
            cm.get(e, xs(f.n));
            cm.get(e, f.m);
            e.k64(0);
            e.callTable(@intFromPtr(&pauth.jitPacga));
            cm.set(e, xs(f.d));
        },
        .pauth_nop => {
            if (e.table and xs(f.d) != ops.zr) {
                const pac_off = jc.priv_off + @offsetOf(@FieldType(kwemu.Cpu, "priv"), "a64") + @offsetOf(state.Priv, "pac_enabled");
                e.get(jc.l_cpu);
                e.addr();
                e.mem(W.i32_load, 2, pac_off);
                e.k32(f.h);
                e.op(W.i32_and);
                e.open(W.@"if", W.void_t);
                e.get(jc.l_cpu);
                cm.get(e, xs(f.d));
                if (f.a == 32) e.k64(0) else cm.get(e, f.a);
                e.k64(f.op);
                e.callTable(@intFromPtr(&pauth.jitPauth));
                cm.set(e, xs(f.d));
                e.close();
            }
        },'''),
        ('''        .pauth_br => {
            // Note: tier.zig appends a synthetic .goto after every .generic terminator,
            // so we must branch out (or dispatch to a region member) directly here rather
            // than falling through into that .goto.
            jit.sync(e);
            cm.get(e, xs(f.n));
            e.set(cm.l_npc);
            if (f.q) {''',
         '''        .pauth_br => {
            // Note: tier.zig appends a synthetic .goto after every .generic terminator,
            // so we must branch out (or dispatch to a region member) directly here rather
            // than falling through into that .goto.
            jit.sync(e);
            cm.get(e, xs(f.n));
            e.set(cm.l_npc);
            if (e.table) {
                const pac_off = jc.priv_off + @offsetOf(@FieldType(kwemu.Cpu, "priv"), "a64") + @offsetOf(state.Priv, "pac_enabled");
                e.get(jc.l_cpu);
                e.addr();
                e.mem(W.i32_load, 2, pac_off);
                e.k32(f.h);
                e.op(W.i32_and);
                e.open(W.@"if", W.void_t);
                e.get(jc.l_cpu);
                e.get(cm.l_npc);
                if (f.a == 32) e.k64(0) else cm.get(e, f.a);
                e.k64(f.op);
                e.callTable(@intFromPtr(&pauth.jitPauth));
                e.set(cm.l_npc);
                e.close();
            }
            if (f.q) {'''),
        ('''        .ldraa => {
            cm.get(e, f.n);
            if (f.k != 0) {
                e.k64(f.k);
                e.op(W.i64_add);
            }
            e.set(cm.l_va);''',
         '''        .ldraa => {
            cm.get(e, f.n);
            e.set(cm.l_va);
            if (e.table) {
                const pac_off = jc.priv_off + @offsetOf(@FieldType(kwemu.Cpu, "priv"), "a64") + @offsetOf(state.Priv, "pac_enabled");
                e.get(jc.l_cpu);
                e.addr();
                e.mem(W.i32_load, 2, pac_off);
                e.k32(f.h);
                e.op(W.i32_and);
                e.open(W.@"if", W.void_t);
                e.get(jc.l_cpu);
                e.get(cm.l_va);
                e.k64(0);
                e.k64(f.op);
                e.callTable(@intFromPtr(&pauth.jitPauth));
                e.set(cm.l_va);
                e.close();
            }
            if (f.k != 0) {
                e.get(cm.l_va);
                e.k64(f.k);
                e.op(W.i64_add);
                e.set(cm.l_va);
            }'''),
    ])


# ---------------------------------------------------------------------------
# 3. Zero-Spill IXC == 0 FP16/FP32/FP64 Fast Paths (generic.zig + vec.zig)
# ---------------------------------------------------------------------------
if OPT_FP_IXC0:
    edit('src/a64/jit/generic.zig', [
        # 3a. Scalar FCVT Hd, Sn & Hd, Dn: drop IXC == 1 & FZ == 0 requirement, OR IXC from cut bits
        ('''        2 => {
            // FCVT Hd, Sn: fast RNE path for +-0.0 (always exact) or normal exp32 in 113..141
            // when FPCR.(RMode|AHP|FZ) == 0 and FPSR.IXC is already set.
            const fpcr_mask: u64 = @as(u64, (@as(u32, 3) << c.FPCR_RMODE_SHIFT) | c.FPCR_AHP | c.FPCR_FZ);
            const ixc: u64 = @as(u64, c.FPSR_IXC) << 32;
            e.get(ln);
            e.k64(0x7fff_ffff);
            e.op(W.i64_and);
            e.tee(t1);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(16);
            e.op(W.i64_shr_u);
            e.k64(0x8000);
            e.op(W.i64_and);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            // Check 113 <= exp32 <= 141 and (FPCR & mask == 0 && FPSR.IXC != 0)
            e.get(t1);
            e.k64(23);
            e.op(W.i64_shr_u);
            e.k64(113);
            e.op(W.i64_sub);
            e.k64(29); // 113..141 inclusive
            e.op(W.i64_lt_u);
            e.get(jc.l_x);
            e.addr();
            e.mem(W.i64_load, 2, fpcr_off);
            e.k64(fpcr_mask | ixc);
            e.op(W.i64_and);
            e.k64(ixc);
            e.op(W.i64_eq);
            e.op(W.i32_and);
            e.open(W.@"if", W.void_t);
            // RNE round: h = ((ln >> 16) & 0x8000) | (((t1 + 0xfff + ((t1 >> 13) & 1)) - (112 << 23)) >> 13)
            e.get(ln);
            e.k64(16);
            e.op(W.i64_shr_u);
            e.k64(0x8000);
            e.op(W.i64_and);
            e.get(t1);
            e.k64(0x0fff);
            e.op(W.i64_add);
            e.get(t1);
            e.k64(13);
            e.op(W.i64_shr_u);
            e.k64(1);
            e.op(W.i64_and);
            e.op(W.i64_add);
            e.k64(112 << 23);
            e.op(W.i64_sub);
            e.k64(13);
            e.op(W.i64_shr_u);
            e.op(W.i64_or);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            fpSlow(e, f, at);
            e.close();
            e.close();
        },
        else => {
            // FCVT Hd, Dn: fast RNE path for +-0.0 or normal exp64 in 1009..1037
            const fpcr_mask: u64 = @as(u64, (@as(u32, 3) << c.FPCR_RMODE_SHIFT) | c.FPCR_AHP | c.FPCR_FZ);
            const ixc: u64 = @as(u64, c.FPSR_IXC) << 32;
            e.get(ln);
            e.k64(0x7fff_ffff_ffff_ffff);
            e.op(W.i64_and);
            e.tee(t1);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(48);
            e.op(W.i64_shr_u);
            e.k64(0x8000);
            e.op(W.i64_and);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            e.get(t1);
            e.k64(52);
            e.op(W.i64_shr_u);
            e.k64(1009);
            e.op(W.i64_sub);
            e.k64(29); // 1009..1037 inclusive
            e.op(W.i64_lt_u);
            e.get(jc.l_x);
            e.addr();
            e.mem(W.i64_load, 2, fpcr_off);
            e.k64(fpcr_mask | ixc);
            e.op(W.i64_and);
            e.k64(ixc);
            e.op(W.i64_eq);
            e.op(W.i32_and);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(48);
            e.op(W.i64_shr_u);
            e.k64(0x8000);
            e.op(W.i64_and);
            e.get(t1);
            e.k64((@as(u64, 1) << 41) - 1);
            e.op(W.i64_add);
            e.get(t1);
            e.k64(42);
            e.op(W.i64_shr_u);
            e.k64(1);
            e.op(W.i64_and);
            e.op(W.i64_add);
            e.k64(@as(u64, 1008) << 52);
            e.op(W.i64_sub);
            e.k64(42);
            e.op(W.i64_shr_u);
            e.op(W.i64_or);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            fpSlow(e, f, at);
            e.close();
            e.close();
            _ = t2;
        },''',
         '''        2 => {
            // FCVT Hd, Sn: fast RNE path for +-0.0 or normal exp32 in 113..141
            // when FPCR.(RMode|AHP) == 0; sets IXC inline even when FPSR.IXC == 0.
            const fpcr_m32: i32 = @bitCast(@as(u32, (3 << c.FPCR_RMODE_SHIFT) | c.FPCR_AHP));
            e.get(ln);
            e.k64(0x7fff_ffff);
            e.op(W.i64_and);
            e.tee(t1);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(16);
            e.op(W.i64_shr_u);
            e.k64(0x8000);
            e.op(W.i64_and);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            e.get(t1);
            e.k64(23);
            e.op(W.i64_shr_u);
            e.k64(113);
            e.op(W.i64_sub);
            e.k64(29); // 113..141 inclusive (cannot be denormal, overflow, or tiny)
            e.op(W.i64_lt_u);
            e.get(jc.l_x);
            e.addr();
            e.mem(W.i32_load, 2, fpcr_off);
            e.k32(fpcr_m32);
            e.op(W.i32_and);
            e.op(W.i32_eqz);
            e.op(W.i32_and);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(16);
            e.op(W.i64_shr_u);
            e.k64(0x8000);
            e.op(W.i64_and);
            e.get(t1);
            e.k64(0x0fff);
            e.op(W.i64_add);
            e.get(t1);
            e.k64(13);
            e.op(W.i64_shr_u);
            e.k64(1);
            e.op(W.i64_and);
            e.op(W.i64_add);
            e.k64(112 << 23);
            e.op(W.i64_sub);
            e.k64(13);
            e.op(W.i64_shr_u);
            e.op(W.i64_or);
            e.set(t2);
            e.get(t1);
            e.k64(0x1fff);
            e.op(W.i64_and);
            e.op(W.i64_eqz);
            e.op(W.i32_eqz);
            orIxcIf(e);
            e.get(t2);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            fpSlow(e, f, at);
            e.close();
            e.close();
        },
        else => {
            // FCVT Hd, Dn: fast RNE path for +-0.0 or normal exp64 in 1009..1037
            const fpcr_m32: i32 = @bitCast(@as(u32, (3 << c.FPCR_RMODE_SHIFT) | c.FPCR_AHP));
            e.get(ln);
            e.k64(0x7fff_ffff_ffff_ffff);
            e.op(W.i64_and);
            e.tee(t1);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(48);
            e.op(W.i64_shr_u);
            e.k64(0x8000);
            e.op(W.i64_and);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            e.get(t1);
            e.k64(52);
            e.op(W.i64_shr_u);
            e.k64(1009);
            e.op(W.i64_sub);
            e.k64(29); // 1009..1037 inclusive
            e.op(W.i64_lt_u);
            e.get(jc.l_x);
            e.addr();
            e.mem(W.i32_load, 2, fpcr_off);
            e.k32(fpcr_m32);
            e.op(W.i32_and);
            e.op(W.i32_eqz);
            e.op(W.i32_and);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(48);
            e.op(W.i64_shr_u);
            e.k64(0x8000);
            e.op(W.i64_and);
            e.get(t1);
            e.k64((@as(u64, 1) << 41) - 1);
            e.op(W.i64_add);
            e.get(t1);
            e.k64(42);
            e.op(W.i64_shr_u);
            e.k64(1);
            e.op(W.i64_and);
            e.op(W.i64_add);
            e.k64(@as(u64, 1008) << 52);
            e.op(W.i64_sub);
            e.k64(42);
            e.op(W.i64_shr_u);
            e.op(W.i64_or);
            e.set(t2);
            e.get(t1);
            e.k64((@as(u64, 1) << 42) - 1);
            e.op(W.i64_and);
            e.op(W.i64_eqz);
            e.op(W.i32_eqz);
            orIxcIf(e);
            e.get(t2);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            fpSlow(e, f, at);
            e.close();
            e.close();
        },'''),
        # 3b. Scalar f64 FMUL/FNMUL when IXC == 0 (using relaxed FMA when jc.fma_ok)
        ('''    if (!dbl) {
        inRange(e, t0, false);''',
         '''    if (dbl and f.kind == .farith and f.op == 0 and e.simd and jc.fma_ok) {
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
    }
    if (!dbl) {
        inRange(e, t0, false);'''),
        ('''    e.close();
    if (!dbl) e.close();
}''',
         '''    e.close();
    if (!dbl) e.close();
    if (dbl and f.kind == .farith and f.op == 0 and e.simd and jc.fma_ok) e.close();
}'''),
    ])

    # 3c. Vector FADD/FSUB/FABD/FADDP & FMUL (2S/4S/2D), FCVTZ (2S/4S), FCVTN (4S->4H) when IXC == 0
    edit('src/a64/jit/vec.zig', [
        ('''    fpcrFast(e);
    e.op(W.i32_and);
    ixcSet(e);
    if (v.k == .fp_addp) {
        // Addition of binary floats is on the subnormal grid. A result of
        // zero is exact; fzOkV still checks for an input flushed by Arm.
        e.get(r_loc);
        e.vop(if (dbl) cm.S.f64x2_abs else cm.S.f32x4_abs);
        if (!v.q) {
            k128(e, ~@as(u64, 0), 0);
            e.vop(v128_and);
        }
        e.vop(v128_any_true);
        e.op(W.i32_eqz);
        e.op(W.i32_or);
    }
    e.op(W.i32_and);
    fzOkV(e, &.{ a_loc, b_loc }, dbl, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(r_loc);
    if (v.x == 4) e.vop(if (dbl) cm.S.f64x2_abs else cm.S.f32x4_abs);
    setFpRes(e, v);
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();''',
         '''    fpcrFast(e);
    e.op(W.i32_and);
    fzOkV(e, &.{ a_loc, b_loc }, dbl, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    ixcSet(e);
    e.open(W.@"if", W.void_t);
    e.get(r_loc);
    if (v.x == 4) e.vop(if (dbl) cm.S.f64x2_abs else cm.S.f32x4_abs);
    setFpRes(e, v);
    e.op(W.@"else");
    if (v.x == 0 or v.x == 1 or v.x == 4 or v.k == .fp_addp) {
        // Cold IXC == 0 fast path for FADD/FSUB/FABD/FADDP via vector Knuth TwoSum:
        // bb = r - a, err = (a - (r - bb)) + (b' - bb). Eliminates jitFp spills on
        // exact UI layout arithmetic while IXC remains clear.
        const sub_op: u32 = if (dbl) cm.S.f64x2_sub else cm.S.f32x4_sub;
        const add_op: u32 = if (dbl) cm.S.f64x2_add else cm.S.f32x4_add;
        const neg_op: u32 = if (dbl) cm.S.f64x2_neg else cm.S.f32x4_neg;
        const eq_op: u32 = if (dbl) cm.S.f64x2_eq else cm.S.f32x4_eq;
        const ne_op: u32 = if (dbl) cm.S.f64x2_ne else cm.S.f32x4_ne;
        const bb_loc = lq + 3;
        const err_loc = lq + 4;
        e.get(r_loc);
        e.get(a_loc);
        e.vop(sub_op);
        e.set(bb_loc);
        e.get(a_loc);
        e.get(r_loc);
        e.get(bb_loc);
        e.vop(sub_op);
        e.vop(sub_op);
        e.get(b_loc);
        if (v.k != .fp_addp and (v.x == 1 or v.x == 4)) e.vop(neg_op);
        e.get(bb_loc);
        e.vop(sub_op);
        e.vop(add_op);
        e.tee(err_loc);
        e.get(err_loc);
        e.vop(sub_op);
        k128(e, 0, 0);
        e.vop(eq_op);
        e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
        e.open(W.@"if", W.void_t);
        e.get(err_loc);
        k128(e, 0, 0);
        e.vop(ne_op);
        e.vop(v128_any_true);
        orIxcV(e);
        e.get(r_loc);
        if (v.x == 4) e.vop(if (dbl) cm.S.f64x2_abs else cm.S.f32x4_abs);
        setFpRes(e, v);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
    } else if (v.x == 2 and !dbl) {
        // Cold IXC == 0 fast path for 2S/4S FMUL: exact product in f64x2 vs r.
        pushHalfF64(e, a_loc, false);
        pushHalfF64(e, b_loc, false);
        e.vop(cm.S.f64x2_mul);
        pushHalfF64(e, r_loc, false);
        e.vop(cm.S.f64x2_ne);
        if (v.q) {
            pushHalfF64(e, a_loc, true);
            pushHalfF64(e, b_loc, true);
            e.vop(cm.S.f64x2_mul);
            pushHalfF64(e, r_loc, true);
            e.vop(cm.S.f64x2_ne);
            e.vop(v128_or);
        }
        e.vop(v128_any_true);
        orIxcV(e);
        e.get(r_loc);
        setFpRes(e, v);
    } else if (v.x == 2 and dbl and jc.fma_ok) {
        // Cold IXC == 0 fast path for 2D FMUL via f64x2.relaxed_madd(a, b, -r):
        // valid whenever every lane is zero OR exp(a) + exp(b) >= 1076 (no subnormal err).
        e.get(a_loc);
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
        e.get(a_loc);
        e.get(b_loc);
        e.get(r_loc);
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
    e.close();'''),
        ('''    fzOkV(e, &.{a_loc}, false, true);
    e.op(W.i32_and);
    ixcSet(e);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(a_loc);
    vop(e, v.code);
    cm.setVq(e, v.d, v.q);
    e.op(W.@"else");''',
         '''    fzOkV(e, &.{a_loc}, false, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(a_loc);
    vop(e, v.code);
    cm.setVq(e, v.d, v.q);
    e.get(a_loc);
    e.vop(f32x4_trunc);
    e.get(a_loc);
    e.vop(cm.S.f32x4_ne);
    e.vop(v128_any_true);
    orIxcV(e);
    e.op(W.@"else");'''),
        # Vector FCVTN / FCVTN2 (4S -> 4H): drop IXC==1 & FZ==0 gate, OR IXC from cut bits
        ('''    if (v.size == 2) {
        const fpcr_mask: u64 = @as(u64, (@as(u32, 3) << c.FPCR_RMODE_SHIFT) | c.FPCR_AHP | c.FPCR_FZ);
        fpcrIxcMask(e, fpcr_mask);
        e.open(W.@"if", W.void_t);
        get(e, v.n);
        e.set(lq);
        f32x4ToH4(e, lq, lq + 1, lq + 4, lq + 5);
        e.open(W.@"if", W.void_t);
        e.get(lq + 1);
        k128(e, 0, 0);
        vop(e, i16x8_narrow_i32x4_u);
        if (v.q) {
            e.set(lq + 2);
            get(e, v.d);
            e.get(lq + 2);
            shuffle(e, .{ 0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23 });
            cm.setV(e, v.d);
        } else {
            cm.setV(e, v.d);
        }
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        return;
    }''',
         '''    if (v.size == 2) {
        // FCVTN / FCVTN2 (4S -> 4H): fast RNE path when FPCR.(RMode|AHP) == 0;
        // handles IXC == 0 natively by ORing IXC iff any lane had nonzero cut bits.
        const fpcr_m32: i32 = @bitCast(@as(u32, (3 << c.FPCR_RMODE_SHIFT) | c.FPCR_AHP));
        e.get(jc.l_x);
        e.addr();
        e.mem(W.i32_load, 2, fpcr_off);
        e.k32(fpcr_m32);
        e.op(W.i32_and);
        e.op(W.i32_eqz);
        e.open(W.@"if", W.void_t);
        get(e, v.n);
        e.set(lq);
        f32x4ToH4(e, lq, lq + 1, lq + 4, lq + 5);
        e.open(W.@"if", W.void_t);
        e.get(lq + 1);
        k128(e, 0, 0);
        vop(e, i16x8_narrow_i32x4_u);
        if (v.q) {
            e.set(lq + 2);
            get(e, v.d);
            e.get(lq + 2);
            shuffle(e, .{ 0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23 });
            cm.setV(e, v.d);
        } else {
            cm.setV(e, v.d);
        }
        e.get(lq + 4);
        k32x4(e, 0x1fff);
        e.vop(v128_and);
        e.vop(v128_any_true);
        orIxcV(e);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        return;
    }'''),
    ])


# ---------------------------------------------------------------------------
# 4. Inline Vector FP16 FMLA/FMLS (.4H/.8H, FEAT_ASIMDHP)
# ---------------------------------------------------------------------------
if OPT_FP16_MLA:
    edit('src/a64/jit/vec.zig', [
        ('''    /// Vector FP16 arithmetic (FEAT_ASIMDHP: FADD/FSUB/FMUL/FDIV .4H/.8H) via f32x4 SIMD.
    fp_bin16,''',
         '''    /// Vector FP16 arithmetic (FEAT_ASIMDHP: FADD/FSUB/FMUL/FDIV .4H/.8H) via f32x4 SIMD.
    fp_bin16,
    /// Vector FP16 FMLA (x=0) / FMLS (x=1) (.4H/.8H, FEAT_ASIMDHP) via f32x4 relaxed_madd/nmadd.
    fp_mla16,'''),
        ('''/// Vector FP16 three-same (FEAT_ASIMDHP): FADD, FSUB, FMUL, FDIV (.4H, .8H).
fn threeSameFp16(raw: u32) ?V {
    var v = regs3(raw, .fp_bin16);
    v.imm = raw;
    v.size = 1;
    v.feat = .asimdhp;
    const k = (@as(u32, @intFromBool(bit(raw, 29))) << 6) | (@as(u32, @intFromBool(bit(raw, 23))) << 5) | (0b11000 | bits(raw, 13, 11));
    v.code = switch (k) {
        0b0_0_11010 => cm.S.f32x4_add, // FADD
        0b0_1_11010 => cm.S.f32x4_sub, // FSUB
        0b1_0_11011 => cm.S.f32x4_mul, // FMUL
        0b1_0_11111 => cm.S.f32x4_div, // FDIV
        else => return null,
    };
    return v;
}''',
         '''/// Vector FP16 three-same (FEAT_ASIMDHP): FADD, FSUB, FMUL, FDIV, FMLA, FMLS (.4H, .8H).
fn threeSameFp16(raw: u32) ?V {
    var v = regs3(raw, .fp_bin16);
    v.imm = raw;
    v.size = 1;
    v.feat = .asimdhp;
    const k = (@as(u32, @intFromBool(bit(raw, 29))) << 6) | (@as(u32, @intFromBool(bit(raw, 23))) << 5) | (0b11000 | bits(raw, 13, 11));
    switch (k) {
        0b0_0_11010 => v.code = cm.S.f32x4_add, // FADD
        0b0_1_11010 => v.code = cm.S.f32x4_sub, // FSUB
        0b1_0_11011 => v.code = cm.S.f32x4_mul, // FMUL
        0b1_0_11111 => v.code = cm.S.f32x4_div, // FDIV
        0b0_0_11001, 0b0_1_11001 => {
            v.k = .fp_mla16;
            v.x = @intFromBool(bit(raw, 23)); // 0 FMLA, 1 FMLS
            v.code = if (v.x == 1) cm.S.f32x4_relaxed_nmadd else cm.S.f32x4_relaxed_madd;
        },
        else => return null,
    }
    return v;
}'''),
        ('''        .bsl, .long, .mla, .fp_mla, .sha1c, .sha1p, .sha1m, .sha1su0, .sha256h, .sha256h2, .sha256su1, .sha512h, .sha512h2, .sha512su1 => nm.with(vr(v.d)).with(vw(v.d)),''',
         '''        .bsl, .long, .mla, .fp_mla, .fp_mla16, .sha1c, .sha1p, .sha1m, .sha1su0, .sha256h, .sha256h2, .sha256su1, .sha512h, .sha512h2, .sha512su1 => nm.with(vr(v.d)).with(vw(v.d)),'''),
        ('''        .fp_bin16 => emitFpBin16(e, v, at),''',
         '''        .fp_bin16 => emitFpBin16(e, v, at),
        .fp_mla16 => emitFpMla16(e, v, at),'''),
        ('''        .fp_bin, .fp_bin16, .fp_addp, .fp_minmax, .fp_mla, .fp_cmp => if (v.m != v.n) cm.storeV(e, v.m),
        else => {},
    }
    if (v.k == .fp_mla and v.d != v.n and v.d != v.m) cm.storeV(e, v.d);''',
         '''        .fp_bin, .fp_bin16, .fp_mla16, .fp_addp, .fp_minmax, .fp_mla, .fp_cmp => if (v.m != v.n) cm.storeV(e, v.m),
        else => {},
    }
    if ((v.k == .fp_mla or v.k == .fp_mla16) and v.d != v.n and v.d != v.m) cm.storeV(e, v.d);'''),
        ('''/// Vector FP16 FADD/FSUB/FMUL/FDIV (.4H, .8H) via Wasm f32x4 SIMD.
fn emitFpBin16(e: *Emit, v: V, at: At) void {''',
         '''/// Vector FP16 FMLA/FMLS (.4H, .8H) via Wasm f32x4 relaxed_madd/nmadd:
/// rejects exact f16 midpoint ties (`(t_abs & 0x1fff) == 0x1000`) so single-rounding
/// to binary32 followed by RNE to binary16 is mathematically free of double rounding.
fn emitFpMla16(e: *Emit, v: V, at: At) void {
    if (!jc.fma_ok) {
        vecFpSlow(e, v, at);
        return;
    }
    const fpcr_mask: u64 = @as(u64, (@as(u32, 3) << c.FPCR_RMODE_SHIFT) | c.FPCR_FZ16);
    fpcrIxcMask(e, fpcr_mask);
    e.set(lw); // ok flag
    const halves: usize = if (v.q) 2 else 1;
    for (0..halves) |hi_i| {
        const hi = hi_i == 1;
        h4ToF32x4(e, v.n, hi, lq, lq + 4, lq + 5);
        h4ToF32x4(e, v.m, hi, lq + 1, lq + 4, lq + 5);
        e.op(W.i32_and);
        h4ToF32x4(e, v.d, hi, lq + 2, lq + 4, lq + 5);
        e.op(W.i32_and);
        e.get(lw);
        e.op(W.i32_and);
        e.set(lw);
        e.get(lq);
        e.get(lq + 1);
        e.get(lq + 2);
        vop(e, v.code);
        e.set(lq + 2);
        f32x4ToH4(e, lq + 2, if (hi) lq + 6 else lq + 3, lq + 4, lq + 5);
        // Reject exact f16 midpoint ties ((t_abs & 0x1fff) == 0x1000) to guarantee zero double rounding
        e.get(lq + 4);
        k32x4(e, 0x1fff);
        e.vop(v128_and);
        k32x4(e, 0x1000);
        vop(e, op_ne[2]);
        e.vop(cm.S.i32x4_all_true);
        e.op(W.i32_and);
        e.get(lw);
        e.op(W.i32_and);
        e.set(lw);
    }
    e.get(lw);
    e.open(W.@"if", W.void_t);
    e.get(lq + 3);
    if (v.q) e.get(lq + 6) else k128(e, 0, 0);
    vop(e, i16x8_narrow_i32x4_u);
    cm.setV(e, v.d);
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}

/// Vector FP16 FADD/FSUB/FMUL/FDIV (.4H, .8H) via Wasm f32x4 SIMD.
fn emitFpBin16(e: *Emit, v: V, at: At) void {'''),
    ])


# ---------------------------------------------------------------------------
# 5. Decoupled Super-Page Batching (Fixes v15 Ab2 Compile Storm)
# ---------------------------------------------------------------------------
if OPT_PAGE_FIX:
    edit('src/emu/kwemu.zig', [
        ('''    pub inline fn bumpValEpoch(self: *Cpu) void {
        const e = self.priv.val_epoch +% 1;
        self.priv.val_epoch = if (e == 0) 1 else e;
        if (jc.enabled) jc.bumpPageVer(self);
    }''',
         '''    pub inline fn bumpValEpoch(self: *Cpu) void {
        const e = self.priv.val_epoch +% 1;
        self.priv.val_epoch = if (e == 0) 1 else e;
    }'''),
        ('''    pub fn retireAll(self: *Cpu) void {
        self.bumpValEpoch();''',
         '''    pub fn retireAll(self: *Cpu) void {
        self.bumpValEpoch();
        if (jc.enabled) jc.bumpPageVer(self);'''),
        ('''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        self.bumpValEpoch();''',
         '''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        self.bumpValEpoch();
        if (jc.enabled) jc.bumpPageVer(self);'''),
        ('''    pub fn resetCache(self: *Cpu) void {
        count(self, "resets", 1);''',
         '''    pub fn resetCache(self: *Cpu) void {
        count(self, "resets", 1);
        if (jc.enabled) jc.bumpPageVer(self);'''),
    ])
    edit('src/emu/jitcore.zig', [
        ('pub const buf_size = 60 * 1024;',
         'pub const buf_size = 65024;'),
        ('pub const tier1_members = 16;',
         'pub const tier1_members = 16;\npub const page_batch_members = 24;'),
        ('''    page_done_tag: [1024]u64,
    page_done_ver: [1024]u32,''',
         '''    page_done_tag: [4096]u64,
    page_done_ver: [4096]u32,'''),
        ('''                    const di: usize = @intCast((b.pc >> 12) & 1023);''',
         '''                    const di: usize = @intCast((b.pc >> 12) & 4095);'''),
        ('''            const di: usize = @intCast((b.pc >> 12) & 1023);''',
         '''            const di: usize = @intCast((b.pc >> 12) & 4095);'''),
        ('''            const limit: usize = @min(st.region_max, tier1_members);''',
         '''            const limit: usize = @min(st.region_max, page_batch_members);'''),
    ])

# Append v16 JIT unit + lockstep tests
test_file = Path('kw-v16-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v16-opt (simd_core={OPT_SIMD_CORE}, pauth={OPT_PAUTH}, fp_ixc0={OPT_FP_IXC0}, fp16_mla={OPT_FP16_MLA}, page_fix={OPT_PAGE_FIX}) to {target}')
