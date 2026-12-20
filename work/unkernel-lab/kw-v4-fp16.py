# SPDX-License-Identifier: GPL-2.0-or-later
"""Layer native ARMv8.2-A FEAT_FP16 (FEAT_FPHP + FEAT_ASIMDHP, FPCR.FZ16, inline scalar/vector FP16 moves/imms/csel) onto kw-v3-isa."""
from pathlib import Path
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v3-isa.py', str(target)], check=True)

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# 1. include/kw_emu.h: add KW_ISA_FPHP, KW_ISA_ASIMDHP
edit('include/kw_emu.h', [
    ('#define KW_ISA_PACG\t(1ULL << 11)\t/* Pointer authentication generic key PACGA (HWCAP_PACG) */',
     '''#define KW_ISA_PACG\t(1ULL << 11)\t/* Pointer authentication generic key PACGA (HWCAP_PACG) */
#define KW_ISA_FPHP\t(1ULL << 12)\t/* Scalar half-precision FP (HWCAP_FPHP) */
#define KW_ISA_ASIMDHP\t(1ULL << 13)\t/* AdvSIMD half-precision FP (HWCAP_ASIMDHP) */'''),
])

# 2. src/a64/common.zig: add fphp and asimdhp features
edit('src/a64/common.zig', [
    ('pub const Feature = enum(u6) { aes = 0, pmull = 1, sha1 = 2, sha2 = 3, crc32 = 4, lse = 5, sha512 = 6, sha3 = 7, lrcpc = 8, jscvt = 9, paca = 10, pacg = 11 };',
     'pub const Feature = enum(u6) { aes = 0, pmull = 1, sha1 = 2, sha2 = 3, crc32 = 4, lse = 5, sha512 = 6, sha3 = 7, lrcpc = 8, jscvt = 9, paca = 10, pacg = 11, fphp = 12, asimdhp = 13 };'),
    ('pub const implemented: u64 = featureBit(.aes) | featureBit(.pmull) | featureBit(.sha1) | featureBit(.sha2) | featureBit(.crc32) | featureBit(.lse) | featureBit(.sha512) | featureBit(.sha3) | featureBit(.lrcpc) | featureBit(.jscvt) | featureBit(.paca) | featureBit(.pacg);',
     'pub const implemented: u64 = featureBit(.aes) | featureBit(.pmull) | featureBit(.sha1) | featureBit(.sha2) | featureBit(.crc32) | featureBit(.lse) | featureBit(.sha512) | featureBit(.sha3) | featureBit(.lrcpc) | featureBit(.jscvt) | featureBit(.paca) | featureBit(.pacg) | featureBit(.fphp) | featureBit(.asimdhp);'),
])

# 3. src/a64/run.zig: assert 14 KW_ISA_* feature bits
edit('src/a64/run.zig', [
    ('''    for (.{ "aes", "pmull", "sha1", "sha2", "crc32", "lse", "sha512", "sha3", "lrcpc", "jscvt", "paca", "pacg" }, .{ kw_h.KW_ISA_AES, kw_h.KW_ISA_PMULL, kw_h.KW_ISA_SHA1, kw_h.KW_ISA_SHA2, kw_h.KW_ISA_CRC32, kw_h.KW_ISA_LSE, kw_h.KW_ISA_SHA512, kw_h.KW_ISA_SHA3, kw_h.KW_ISA_LRCPC, kw_h.KW_ISA_JSCVT, kw_h.KW_ISA_PACA, kw_h.KW_ISA_PACG }) |name, v|
        std.debug.assert(c.featureBit(@field(c.Feature, name)) == v);
    std.debug.assert(@typeInfo(c.Feature).@"enum".fields.len == 12);''',
     '''    for (.{ "aes", "pmull", "sha1", "sha2", "crc32", "lse", "sha512", "sha3", "lrcpc", "jscvt", "paca", "pacg", "fphp", "asimdhp" }, .{ kw_h.KW_ISA_AES, kw_h.KW_ISA_PMULL, kw_h.KW_ISA_SHA1, kw_h.KW_ISA_SHA2, kw_h.KW_ISA_CRC32, kw_h.KW_ISA_LSE, kw_h.KW_ISA_SHA512, kw_h.KW_ISA_SHA3, kw_h.KW_ISA_LRCPC, kw_h.KW_ISA_JSCVT, kw_h.KW_ISA_PACA, kw_h.KW_ISA_PACG, kw_h.KW_ISA_FPHP, kw_h.KW_ISA_ASIMDHP }) |name, v|
        std.debug.assert(c.featureBit(@field(c.Feature, name)) == v);
    std.debug.assert(@typeInfo(c.Feature).@"enum".fields.len == 14);'''),
])

# 4. src/a64/branch.zig: ID_AA64PFR0_EL1 FP/AdvSIMD fields + FPCR.FZ16 writable when FP16 active
edit('src/a64/branch.zig', [
    ('            .fpcr => s.r.fpcr = @as(u32, @truncate(x)) & c.FPCR_MASK,',
     '            .fpcr => s.r.fpcr = @as(u32, @truncate(x)) & (c.FPCR_MASK | (if (c.has(s, .fphp) or c.has(s, .asimdhp)) c.FPCR_FZ16 else 0)),'),
    ('        (4 << 3) | 0 => id_aa64pfr0,',
     '        (4 << 3) | 0 => id_aa64pfr0 | (if (c.has(s, .fphp)) @as(u64, 1) << 16 else 0) | (if (c.has(s, .asimdhp)) @as(u64, 1) << 20 else 0),'),
])

# 4b. src/cpu/fpu.zig: guard f32 fast paths with B == u32 and lower f16 sqrt via f64 (no wasm soft-fp libcall)
edit('src/cpu/fpu.zig', [
    ('''                } else {
                    const x: f64 = h(a);
                    const y: f64 = h(b);
                    const r = x + y;
                    const r32: f32 = @floatCast(r);''',
     '''                } else if (B == u32) {
                    const x: f64 = h(a);
                    const y: f64 = h(b);
                    const r = x + y;
                    const r32: f32 = @floatCast(r);'''),
    ('''                } else {
                    const r = @as(f64, h(a)) * @as(f64, h(b)); // exact
                    const r32: f32 = @floatCast(r);''',
     '''                } else if (B == u32) {
                    const r = @as(f64, h(a)) * @as(f64, h(b)); // exact
                    const r32: f32 = @floatCast(r);'''),
    ('''                } else {
                    const x: f64 = h(a);
                    const y: f64 = h(b);
                    const r32: f32 = @floatCast(x / y);''',
     '''                } else if (B == u32) {
                    const x: f64 = h(a);
                    const y: f64 = h(b);
                    const r32: f32 = @floatCast(x / y);'''),
    ('            const rb: B = @bitCast(@sqrt(h(a))); // correctly rounded (RNE), always normal',
     '''            const rb: B = if (B == u16) blk: {
                const ua0 = unpack(a);
                const d_bits: u64 = (@as(u64, @intCast(ua0.e + 1023)) << 52) | ((ua0.m >> 10) & ((@as(u64, 1) << 52) - 1));
                const sr: u64 = @bitCast(@sqrt(@as(f64, @bitCast(d_bits))));
                const se: i32 = @as(i32, @intCast((sr >> 52) & 0x7ff)) - 1023;
                const sm: u64 = ((sr & ((@as(u64, 1) << 52) - 1)) | (@as(u64, 1) << 52)) << 10;
                var dummy: u32 = 0;
                break :blk roundPack(false, se, sm, RNE, &dummy);
            } else @bitCast(@sqrt(h(a))); // correctly rounded (RNE), always normal'''),
])

# 5. src/a64/fparith.zig: support FPCR.FZ16 for u16 arithmetic/compares/fixed-point (never FCVT)
edit('src/a64/fparith.zig', [
    ('''inline fn flushIn(comptime B: type, x: B, fpcr: u32, fl: *u32) B {
    if (B == u16 or fpcr & c.FPCR_FZ == 0) return x;
    if (x & (P(B).inf) == 0 and x & P(B).mmask != 0) {
        fl.* |= IDC;
        return x & P(B).sign;
    }
    return x;
}''',
     '''inline fn flushEnabled(comptime B: type, fpcr: u32) bool {
    return (fpcr & (if (B == u16) c.FPCR_FZ16 else c.FPCR_FZ)) != 0;
}
inline fn flushIn(comptime B: type, x: B, fpcr: u32, fl: *u32) B {
    if (!flushEnabled(B, fpcr)) return x;
    if (x & (P(B).inf) == 0 and x & P(B).mmask != 0) {
        fl.* |= IDC;
        return x & P(B).sign;
    }
    return x;
}
inline fn flushInConvert(comptime B: type, x: B, fpcr: u32, fl: *u32) B {
    if (B == u16 or fpcr & c.FPCR_FZ == 0) return x;
    if (x & (P(B).inf) == 0 and x & P(B).mmask != 0) {
        fl.* |= IDC;
        return x & P(B).sign;
    }
    return x;
}'''),
    ('    if (fpcr & c.FPCR_FZ != 0) {',
     '    if (flushEnabled(B, fpcr)) {'),
    ('    if (fpcr & c.FPCR_FZ != 0 and e >= 2 * p.bias - 1) { // the result would be denormal',
     '    if (flushEnabled(B, fpcr) and e >= 2 * p.bias - 1) { // the result would be denormal'),
    ('    const x = flushIn(From, a, fpcr, fl);',
     '    const x = flushInConvert(From, a, fpcr, fl);'),
    ('''    const flush = B != u16 and fpcr & c.FPCR_FZ != 0;
    return roundArm(B, s, e, m, rnd, flush, B == u16 and fpcr & c.FPCR_AHP != 0, fl);''',
     '''    const flush = flushEnabled(B, fpcr);
    return roundArm(B, s, e, m, rnd, flush, false, fl);'''),
    ('''inline fn gtv(comptime B: type, x: B, y: B) bool {
    const H = fpu.Fmt(B).H;
    return @as(H, @bitCast(x)) > @as(H, @bitCast(y));
}''',
     '''inline fn gtv(comptime B: type, x: B, y: B) bool {
    if (B == u16) {
        const ox: i32 = if (x & 0x8000 != 0) -@as(i32, x & 0x7fff) else @as(i32, x);
        const oy: i32 = if (y & 0x8000 != 0) -@as(i32, y & 0x7fff) else @as(i32, y);
        return ox > oy;
    }
    const H = fpu.Fmt(B).H;
    return @as(H, @bitCast(x)) > @as(H, @bitCast(y));
}'''),
])

# 6. src/a64/fp.zig: complete scalar FP16 (FEAT_FPHP, ftype == 3)
edit('src/a64/fp.zig', [
    ('''            0b0_00_00 => if (to_gpr) c.setX(s, d, c.vs(s, n)) else c.setVs(s, d, c.wr(s, n)),
            0b1_01_00 => if (to_gpr) c.setX(s, d, c.vd(s, n)) else c.setVd(s, d, c.xr(s, n)),
            0b1_10_01 => if (to_gpr) c.setX(s, d, c.lane(u64, c.vq(s, n), 1)) else c.setVq(s, d, c.setLane(u64, c.vq(s, d), 1, c.xr(s, n))),
            else => return c.ill(s, inst), // half precision (FEAT_FP16), unallocated''',
     '''            0b0_00_00 => if (to_gpr) c.setX(s, d, c.vs(s, n)) else c.setVs(s, d, c.wr(s, n)),
            0b1_01_00 => if (to_gpr) c.setX(s, d, c.vd(s, n)) else c.setVd(s, d, c.xr(s, n)),
            0b1_10_01 => if (to_gpr) c.setX(s, d, c.lane(u64, c.vq(s, n), 1)) else c.setVq(s, d, c.setLane(u64, c.vq(s, d), 1, c.xr(s, n))),
            0b0_11_00, 0b1_11_00 => {
                if (!c.has(s, .fphp)) return c.ill(s, inst);
                if (to_gpr) c.setX(s, d, get(u16, s, n)) else put(u16, s, d, @truncate(c.xr(s, n)));
            },
            else => return c.ill(s, inst), // unallocated'''),
    ('''    if (ftype > 1) return c.ill(s, inst); // 10 unallocated, 11 FEAT_FP16
    switch (opcode) {''',
     '''    if (ftype == 2 or (ftype == 3 and !c.has(s, .fphp))) return c.ill(s, inst);
    switch (opcode) {'''),
    ('''    if (ftype > 1) return c.ill(s, inst); // 10 unallocated, 11 FEAT_FP16
    const fbits = 64 - scale;''',
     '''    if (ftype == 2 or (ftype == 3 and !c.has(s, .fphp))) return c.ill(s, inst);
    const fbits = 64 - scale;'''),
    ('''    const r = if (ftype == 0)
        fa.toFixed(u32, get(u32, s, n), fbits, unsigned, size, rnd, fpcr(s), &fl)
    else
        fa.toFixed(u64, get(u64, s, n), fbits, unsigned, size, rnd, fpcr(s), &fl);''',
     '''    const r = switch (ftype) {
        0 => fa.toFixed(u32, get(u32, s, n), fbits, unsigned, size, rnd, fpcr(s), &fl),
        1 => fa.toFixed(u64, get(u64, s, n), fbits, unsigned, size, rnd, fpcr(s), &fl),
        3 => fa.toFixed(u16, get(u16, s, n), fbits, unsigned, size, rnd, fpcr(s), &fl),
        else => unreachable,
    };'''),
    ('''    if (ftype == 0)
        put(u32, s, d, fa.fromFixed(u32, v, size, fbits, unsigned, rmode(s), fpcr(s), &fl))
    else
        put(u64, s, d, fa.fromFixed(u64, v, size, fbits, unsigned, rmode(s), fpcr(s), &fl));''',
     '''    switch (ftype) {
        0 => put(u32, s, d, fa.fromFixed(u32, v, size, fbits, unsigned, rmode(s), fpcr(s), &fl)),
        1 => put(u64, s, d, fa.fromFixed(u64, v, size, fbits, unsigned, rmode(s), fpcr(s), &fl)),
        3 => put(u16, s, d, fa.fromFixed(u16, v, size, fbits, unsigned, rmode(s), fpcr(s), &fl)),
        else => unreachable,
    }'''),
    ('''    return switch (ftype) {
        0 => dp1T(u32, s, inst, opcode, d, n),
        1 => dp1T(u64, s, inst, opcode, d, n),
        else => c.ill(s, inst), // 10 unallocated, 11 FEAT_FP16
    };''',
     '''    return switch (ftype) {
        0 => dp1T(u32, s, inst, opcode, d, n),
        1 => dp1T(u64, s, inst, opcode, d, n),
        3 => if (c.has(s, .fphp)) dp1T(u16, s, inst, opcode, d, n) else c.ill(s, inst),
        else => c.ill(s, inst),
    };'''),
    ('''    s.r.nzcv = switch (c.bits(inst, 23, 22)) {
        0 => fa.compare(u32, get(u32, s, n), if (zero) 0 else get(u32, s, m), signal, fpcr(s), &fl),
        1 => fa.compare(u64, get(u64, s, n), if (zero) 0 else get(u64, s, m), signal, fpcr(s), &fl),
        else => return c.ill(s, inst),
    };''',
     '''    s.r.nzcv = switch (c.bits(inst, 23, 22)) {
        0 => fa.compare(u32, get(u32, s, n), if (zero) 0 else get(u32, s, m), signal, fpcr(s), &fl),
        1 => fa.compare(u64, get(u64, s, n), if (zero) 0 else get(u64, s, m), signal, fpcr(s), &fl),
        3 => if (c.has(s, .fphp)) fa.compare(u16, get(u16, s, n), if (zero) 0 else get(u16, s, m), signal, fpcr(s), &fl) else return c.ill(s, inst),
        else => return c.ill(s, inst),
    };'''),
    ('''    const ftype = c.bits(inst, 23, 22);
    if (ftype > 1) return c.ill(s, inst);
    if (!c.condHolds(s.r.nzcv, @intCast(c.bits(inst, 15, 12)))) {
        s.r.nzcv = c.bits(inst, 3, 0) << 28;
        return .next;
    }
    const signal = c.bit(inst, 4);
    const n = c.rn(inst);
    const m = c.rm(inst);
    var fl: u32 = 0;
    s.r.nzcv = if (ftype == 0)
        fa.compare(u32, get(u32, s, n), get(u32, s, m), signal, fpcr(s), &fl)
    else
        fa.compare(u64, get(u64, s, n), get(u64, s, m), signal, fpcr(s), &fl);''',
     '''    const ftype = c.bits(inst, 23, 22);
    if (ftype == 2 or (ftype == 3 and !c.has(s, .fphp))) return c.ill(s, inst);
    if (!c.condHolds(s.r.nzcv, @intCast(c.bits(inst, 15, 12)))) {
        s.r.nzcv = c.bits(inst, 3, 0) << 28;
        return .next;
    }
    const signal = c.bit(inst, 4);
    const n = c.rn(inst);
    const m = c.rm(inst);
    var fl: u32 = 0;
    s.r.nzcv = switch (ftype) {
        0 => fa.compare(u32, get(u32, s, n), get(u32, s, m), signal, fpcr(s), &fl),
        1 => fa.compare(u64, get(u64, s, n), get(u64, s, m), signal, fpcr(s), &fl),
        3 => fa.compare(u16, get(u16, s, n), get(u16, s, m), signal, fpcr(s), &fl),
        else => unreachable,
    };'''),
    ('''    const ftype = c.bits(inst, 23, 22);
    if (ftype > 1) return c.ill(s, inst);
    const src = if (c.condHolds(s.r.nzcv, @intCast(c.bits(inst, 15, 12)))) c.rn(inst) else c.rm(inst);
    if (ftype == 0) put(u32, s, c.rd(inst), get(u32, s, src)) else put(u64, s, c.rd(inst), get(u64, s, src));''',
     '''    const ftype = c.bits(inst, 23, 22);
    if (ftype == 2 or (ftype == 3 and !c.has(s, .fphp))) return c.ill(s, inst);
    const src = if (c.condHolds(s.r.nzcv, @intCast(c.bits(inst, 15, 12)))) c.rn(inst) else c.rm(inst);
    switch (ftype) {
        0 => put(u32, s, c.rd(inst), get(u32, s, src)),
        1 => put(u64, s, c.rd(inst), get(u64, s, src)),
        3 => put(u16, s, c.rd(inst), get(u16, s, src)),
        else => unreachable,
    }'''),
    ('''    switch (c.bits(inst, 23, 22)) {
        0 => put(u32, s, c.rd(inst), fa.expandImm(u32, imm8)),
        1 => put(u64, s, c.rd(inst), fa.expandImm(u64, imm8)),
        else => return c.ill(s, inst),
    }''',
     '''    switch (c.bits(inst, 23, 22)) {
        0 => put(u32, s, c.rd(inst), fa.expandImm(u32, imm8)),
        1 => put(u64, s, c.rd(inst), fa.expandImm(u64, imm8)),
        3 => if (c.has(s, .fphp)) put(u16, s, c.rd(inst), fa.expandImm(u16, imm8)) else return c.ill(s, inst),
        else => return c.ill(s, inst),
    }'''),
    ('''    return switch (c.bits(inst, 23, 22)) {
        0 => dp2T(u32, s, inst, opcode),
        1 => dp2T(u64, s, inst, opcode),
        else => c.ill(s, inst),
    };''',
     '''    return switch (c.bits(inst, 23, 22)) {
        0 => dp2T(u32, s, inst, opcode),
        1 => dp2T(u64, s, inst, opcode),
        3 => if (c.has(s, .fphp)) dp2T(u16, s, inst, opcode) else c.ill(s, inst),
        else => c.ill(s, inst),
    };'''),
    ('''    return switch (c.bits(inst, 23, 22)) {
        0 => dp3T(u32, s, inst),
        1 => dp3T(u64, s, inst),
        else => c.ill(s, inst),
    };''',
     '''    return switch (c.bits(inst, 23, 22)) {
        0 => dp3T(u32, s, inst),
        1 => dp3T(u64, s, inst),
        3 => if (c.has(s, .fphp)) dp3T(u16, s, inst) else c.ill(s, inst),
        else => c.ill(s, inst),
    };'''),
    ('''        0x1ee22800, // fadd h0, h0, h2 (FEAT_FP16)
        0x1ee04000, // fmov h0, h0 (FEAT_FP16)
        0x1ee20000, // scvtf h0, w0 (FEAT_FP16)
''', ''),
])

# 7. src/a64/simd_move.zig: FMOV Vd.{4H,8H}, #imm8 (o2 = 1, op = 0, cmode = 1111)
edit('src/a64/simd_move.zig', [
    ('const c = @import("common.zig");',
     'const c = @import("common.zig");\nconst fa = @import("fparith.zig");'),
    ('''fn modifiedImm(s: c.St, inst: u32) c.Exit {
    if (c.bit(inst, 11)) return c.ill(s, inst); // o2: FMOV (half), FEAT_FP16
    const q = c.bit(inst, 30);
    const op = c.bit(inst, 29);
    const cmode: u4 = @intCast(c.bits(inst, 15, 12));''',
     '''fn modifiedImm(s: c.St, inst: u32) c.Exit {
    const q = c.bit(inst, 30);
    const op = c.bit(inst, 29);
    const cmode: u4 = @intCast(c.bits(inst, 15, 12));
    if (c.bit(inst, 11)) { // o2: FMOV (vector, half), FEAT_ASIMDHP
        if (!c.has(s, .asimdhp) or op or cmode != 0b1111) return c.ill(s, inst);
        const imm8: u8 = @intCast((c.bits(inst, 18, 16) << 5) | c.bits(inst, 9, 5));
        c.setVec(s, c.rd(inst), q, dup(1, fa.expandImm(u16, imm8)));
        return .next;
    }'''),
])

# 8. src/a64/simd_arith.zig: route AdvSIMD FP16 three-same and two-register misc (vector & scalar)
edit('src/a64/simd_arith.zig', [
    ('''    if (inst & 0x9f00_0400 == 0x0f00_0000) return long.indexed(s, inst, false);
    return c.ill(s, inst); // three same extra, FP16 three same / two-reg misc, unallocated''',
     '''    if (inst & 0x9f00_0400 == 0x0f00_0000) return long.indexed(s, inst, false);
    if (inst & 0x9f60_c400 == 0x0e40_0400) return fp.threeSameFp16(s, inst, false);
    if (inst & 0x9f7e_0c00 == 0x0e78_0800) return fp.twoRegMiscFp16(s, inst, false);
    return c.ill(s, inst); // three same extra, unallocated'''),
    ('''    if (inst & 0xdf00_0400 == 0x5f00_0000) return long.indexed(s, inst, true);
    return c.ill(s, inst);''',
     '''    if (inst & 0xdf00_0400 == 0x5f00_0000) return long.indexed(s, inst, true);
    if (inst & 0xdf60_c400 == 0x5e40_0400) return fp.threeSameFp16(s, inst, true);
    if (inst & 0xdf7e_0c00 == 0x5e78_0800) return fp.twoRegMiscFp16(s, inst, true);
    return c.ill(s, inst);'''),
])

# 9. src/a64/simd_fp.zig: complete AdvSIMD FP16 (three-same, two-reg misc, across lanes, scalar pairwise, shift imm, indexed)
edit('src/a64/simd_fp.zig', [
    ('''pub fn scalarThreeSame(s: c.St, inst: u32) c.Exit {
    return threeSameAny(s, inst, true);
}''',
     '''pub fn scalarThreeSame(s: c.St, inst: u32) c.Exit {
    return threeSameAny(s, inst, true);
}

/// Three same FP16, vector (`0 Q U 01110 a 1 0 Rm 00 o2:0 1 Rn Rd`) and
/// scalar (`01 U 11110 a 1 0 Rm 00 o2:0 1 Rn Rd`).
pub fn threeSameFp16(s: c.St, inst: u32, sc: bool) c.Exit {
    if (!c.has(s, .asimdhp)) return c.ill(s, inst);
    const q = c.bit(inst, 30);
    const info = tsFp(c.bit(inst, 29), c.bit(inst, 23), 0b11000 | c.bits(inst, 13, 11)) orelse return c.ill(s, inst);
    if (sc and !info.scalar) return c.ill(s, inst);
    const n = c.vq(s, c.rn(inst));
    const m = c.vq(s, c.rm(inst));
    const d = c.rd(inst);
    const fc = fpcr(s);
    var fl: u32 = 0;
    const nl: usize = if (sc) 1 else if (q) 8 else 4;
    const r = if (info.pair) mapPair(u16, info.op, n, m, nl, fc, &fl) else mapBin(u16, info.op, n, m, c.vq(s, d), null, nl, fc, &fl);
    c.setVq(s, d, r);
    raise(s, fl);
    return .next;
}

/// Two-register misc FP16, vector (`0 Q U 01110 a 1 11100 opcode 10 Rn Rd`)
/// and scalar (`01 U 11110 a 1 11100 opcode 10 Rn Rd`).
pub fn twoRegMiscFp16(s: c.St, inst: u32, sc: bool) c.Exit {
    if (!c.has(s, .asimdhp)) return c.ill(s, inst);
    const q = c.bit(inst, 30);
    const fc = fpcr(s);
    const info = miscFp(c.bit(inst, 29), c.bit(inst, 23), c.bits(inst, 16, 12), fc) orelse return c.ill(s, inst);
    if (sc and info.where == .vector) return c.ill(s, inst);
    if (!sc and info.where == .scalar) return c.ill(s, inst);
    var fl: u32 = 0;
    const nl: usize = if (sc) 1 else if (q) 8 else 4;
    c.setVq(s, c.rd(inst), mapUn(u16, info.op, c.vq(s, c.rn(inst)), nl, fc, &fl));
    raise(s, fl);
    return .next;
}'''),
    ('''pub fn acrossLanes(s: c.St, inst: u32) c.Exit {
    if (!c.bit(inst, 29) or !c.bit(inst, 30) or c.bit(inst, 22)) return c.ill(s, inst);
    const a = c.bit(inst, 23);
    const op: Bin = if (c.bits(inst, 16, 12) == 0b01100) (if (a) .minnm else .maxnm) else (if (a) .min else .max);
    const e = c.lanes(u32, c.vq(s, c.rn(inst)));
    const fc = fpcr(s);
    var fl: u32 = 0;
    const lo = bin(u32, op, e[0], e[1], 0, fc, &fl);
    const hi = bin(u32, op, e[2], e[3], 0, fc, &fl);
    c.setVs(s, c.rd(inst), bin(u32, op, lo, hi, 0, fc, &fl));
    raise(s, fl);
    return .next;
}''',
     '''pub fn acrossLanes(s: c.St, inst: u32) c.Exit {
    const u = c.bit(inst, 29);
    const q = c.bit(inst, 30);
    if (c.bit(inst, 22)) return c.ill(s, inst);
    const a = c.bit(inst, 23);
    const op: Bin = if (c.bits(inst, 16, 12) == 0b01100) (if (a) .minnm else .maxnm) else (if (a) .min else .max);
    const fc = fpcr(s);
    var fl: u32 = 0;
    if (!u) {
        if (!c.has(s, .asimdhp)) return c.ill(s, inst);
        const e = c.lanes(u16, c.vq(s, c.rn(inst)));
        const lo0 = bin(u16, op, e[0], e[1], 0, fc, &fl);
        const lo1 = bin(u16, op, e[2], e[3], 0, fc, &fl);
        var res = bin(u16, op, lo0, lo1, 0, fc, &fl);
        if (q) {
            const hi0 = bin(u16, op, e[4], e[5], 0, fc, &fl);
            const hi1 = bin(u16, op, e[6], e[7], 0, fc, &fl);
            res = bin(u16, op, res, bin(u16, op, hi0, hi1, 0, fc, &fl), 0, fc, &fl);
        }
        c.setVq(s, c.rd(inst), res);
        raise(s, fl);
        return .next;
    }
    if (!q) return c.ill(s, inst);
    const e = c.lanes(u32, c.vq(s, c.rn(inst)));
    const lo = bin(u32, op, e[0], e[1], 0, fc, &fl);
    const hi = bin(u32, op, e[2], e[3], 0, fc, &fl);
    c.setVs(s, c.rd(inst), bin(u32, op, lo, hi, 0, fc, &fl));
    raise(s, fl);
    return .next;
}'''),
    ('''pub fn scalarPairwise(s: c.St, inst: u32) c.Exit {
    if (!c.bit(inst, 29)) return c.ill(s, inst);
    const a = c.bit(inst, 23);
    const op: Bin = switch (c.bits(inst, 16, 12)) {
        0b01100 => if (a) .minnm else .maxnm,
        0b01101 => if (a) return c.ill(s, inst) else .add,
        0b01111 => if (a) .min else .max,
        else => return c.ill(s, inst),
    };
    const n = c.vq(s, c.rn(inst));
    const fc = fpcr(s);
    var fl: u32 = 0;
    if (c.bit(inst, 22)) {
        const e = c.lanes(u64, n);
        c.setVd(s, c.rd(inst), bin(u64, op, e[0], e[1], 0, fc, &fl));
    } else {
        const e = c.lanes(u32, n);
        c.setVs(s, c.rd(inst), bin(u32, op, e[0], e[1], 0, fc, &fl));
    }
    raise(s, fl);
    return .next;
}''',
     '''pub fn scalarPairwise(s: c.St, inst: u32) c.Exit {
    const u = c.bit(inst, 29);
    const a = c.bit(inst, 23);
    const op: Bin = switch (c.bits(inst, 16, 12)) {
        0b01100 => if (a) .minnm else .maxnm,
        0b01101 => if (a) return c.ill(s, inst) else .add,
        0b01111 => if (a) .min else .max,
        else => return c.ill(s, inst),
    };
    const n = c.vq(s, c.rn(inst));
    const fc = fpcr(s);
    var fl: u32 = 0;
    if (!u) {
        if (!c.has(s, .asimdhp) or c.bit(inst, 22)) return c.ill(s, inst);
        const e = c.lanes(u16, n);
        c.setVq(s, c.rd(inst), bin(u16, op, e[0], e[1], 0, fc, &fl));
    } else if (c.bit(inst, 22)) {
        const e = c.lanes(u64, n);
        c.setVd(s, c.rd(inst), bin(u64, op, e[0], e[1], 0, fc, &fl));
    } else {
        const e = c.lanes(u32, n);
        c.setVs(s, c.rd(inst), bin(u32, op, e[0], e[1], 0, fc, &fl));
    }
    raise(s, fl);
    return .next;
}'''),
    ('''    const dbl = immh & 0b1000 != 0;
    if (!dbl and immh & 0b0100 == 0) return c.ill(s, inst);
    if (dbl and !sc and !q) return c.ill(s, inst);
    const fbits: u32 = (if (dbl) @as(u32, 128) else 64) - immhb;
    const op: Un = if (c.bits(inst, 15, 11) == 0b11100)
        .{ .from_int = .{ .unsigned = u, .fbits = fbits } }
    else
        .{ .to_int = .{ .rnd = .zero, .unsigned = u, .fbits = fbits } };
    const n = c.vq(s, c.rn(inst));
    const fc = fpcr(s);
    var fl: u32 = 0;
    const r = if (dbl)
        mapUn(u64, op, n, if (sc) 1 else 2, fc, &fl)
    else
        mapUn(u32, op, n, if (sc) 1 else if (q) 4 else 2, fc, &fl);''',
     '''    const dbl = immh & 0b1000 != 0;
    const half = !dbl and (immh & 0b0100 == 0);
    if (half and ((immh & 0b0010 == 0) or !c.has(s, .asimdhp))) return c.ill(s, inst);
    if (dbl and !sc and !q) return c.ill(s, inst);
    const fbits: u32 = (if (dbl) @as(u32, 128) else if (half) @as(u32, 32) else 64) - immhb;
    const op: Un = if (c.bits(inst, 15, 11) == 0b11100)
        .{ .from_int = .{ .unsigned = u, .fbits = fbits } }
    else
        .{ .to_int = .{ .rnd = .zero, .unsigned = u, .fbits = fbits } };
    const n = c.vq(s, c.rn(inst));
    const fc = fpcr(s);
    var fl: u32 = 0;
    const r = if (dbl)
        mapUn(u64, op, n, if (sc) 1 else 2, fc, &fl)
    else if (half)
        mapUn(u16, op, n, if (sc) 1 else if (q) 8 else 4, fc, &fl)
    else
        mapUn(u32, op, n, if (sc) 1 else if (q) 4 else 2, fc, &fl);'''),
    ('''    if (!c.bit(inst, 23)) return c.ill(s, inst);
    const dbl = c.bit(inst, 22);
    const h: usize = @intFromBool(c.bit(inst, 11));
    const l: usize = @intFromBool(c.bit(inst, 21));
    if (dbl and (l != 0 or (!sc and !q))) return c.ill(s, inst);
    const n = c.vq(s, c.rn(inst));
    const m = c.vq(s, c.bits(inst, 20, 16));
    const d = c.rd(inst);
    const fc = fpcr(s);
    var fl: u32 = 0;
    // a lane by a run-time index becomes a variable u128 shift (__lshrti3
    // on wasm): select the 64-bit half with a mask, then shift that
    const hm = c.lanes(u64, m);
    const sel: u64 = 0 -% @as(u64, h);
    const half = (hm[0] & ~sel) | (hm[1] & sel);
    const r = if (dbl)
        mapBin(u64, op, n, 0, c.vq(s, d), half, if (sc) 1 else 2, fc, &fl)
    else
        mapBin(u32, op, n, 0, c.vq(s, d), @truncate(half >> @intCast(32 * l)), if (sc) 1 else if (q) 4 else 2, fc, &fl);''',
     '''    const sz = c.bits(inst, 23, 22);
    if (sz == 1) return c.ill(s, inst);
    const h: usize = @intFromBool(c.bit(inst, 11));
    const l: usize = @intFromBool(c.bit(inst, 21));
    const n = c.vq(s, c.rn(inst));
    const d = c.rd(inst);
    const fc = fpcr(s);
    var fl: u32 = 0;
    const r = if (sz == 0) blk: {
        if (!c.has(s, .asimdhp)) return c.ill(s, inst);
        const m_bit: usize = @intFromBool(c.bit(inst, 20));
        const m = c.vq(s, c.bits(inst, 19, 16));
        const hm = c.lanes(u64, m);
        const sel: u64 = 0 -% @as(u64, h);
        const half = (hm[0] & ~sel) | (hm[1] & sel);
        const idx_in_half: u6 = @intCast((l << 5) | (m_bit << 4));
        break :blk mapBin(u16, op, n, 0, c.vq(s, d), @truncate(half >> idx_in_half), if (sc) 1 else if (q) 8 else 4, fc, &fl);
    } else blk: {
        const dbl = sz == 3;
        if (dbl and (l != 0 or (!sc and !q))) return c.ill(s, inst);
        const m = c.vq(s, c.bits(inst, 20, 16));
        // a lane by a run-time index becomes a variable u128 shift (__lshrti3
        // on wasm): select the 64-bit half with a mask, then shift that
        const hm = c.lanes(u64, m);
        const sel: u64 = 0 -% @as(u64, h);
        const half = (hm[0] & ~sel) | (hm[1] & sel);
        break :blk if (dbl)
            mapBin(u64, op, n, 0, c.vq(s, d), half, if (sc) 1 else 2, fc, &fl)
        else
            mapBin(u32, op, n, 0, c.vq(s, d), @truncate(half >> @intCast(32 * l)), if (sc) 1 else if (q) 4 else 2, fc, &fl);
    };'''),
    ('''        0x0e30c800, // fmaxnmv .4h (FEAT_FP16)
''', ''),
    ('''        0x5e30d800, // faddp h (FEAT_FP16)
''', ''),
    ('''        0x0f10e400, // scvtf .4h, #imm (FEAT_FP16)
''', ''),
    ('''        0x0f001000, // fmla .4h by element (FEAT_FP16)
''', ''),
])

# 10. src/a64/jit/generic.zig: inline JIT for FP16 moves/imms/abs/neg/csel + FPCR.FZ16 in MSR FPCR
edit('src/a64/jit/generic.zig', [
    ('''    /// farith: the product negated (FNMUL, op 0).
    neg: bool = false,
};''',
     '''    /// farith: the product negated (FNMUL, op 0).
    neg: bool = false,
    /// Requires FEAT_FPHP (1) or FEAT_ASIMDHP (2).
    fp16: u8 = 0,
};'''),
    ('''        0x9eaf_0000 => return .{ .kind = .ins64, .d = d, .n = n, .h = 1 }, // fmov vd.d[1], xn
        else => {},''',
     '''        0x9eaf_0000 => return .{ .kind = .ins64, .d = d, .n = n, .h = 1 }, // fmov vd.d[1], xn
        0x1ee6_0000, 0x9ee6_0000 => return .{ .kind = .to_x, .d = d, .n = n, .mask = 0xffff, .fp16 = 1 }, // fmov wd/xd, hn
        0x1ee7_0000, 0x9ee7_0000 => return .{ .kind = .from_x, .d = d, .n = n, .mask = 0xffff, .fp16 = 1 }, // fmov hd, wn/xn
        else => {},'''),
    ('''    // AdvSIMD modified immediate: MOVI, MVNI (not ORR/BIC, not FMOV half)
    if (raw & 0x9ff8_0c00 == 0x0f00_0400) {''',
     '''    // AdvSIMD FMOV (vector, half): 0 Q 0 0111100000 a b c 1111 1 1 d e f g h Rd
    if (raw & 0xbff8_fc00 == 0x0f00_fc00) {
        const q = raw & (1 << 30) != 0;
        const imm8: u8 = @intCast((bits(raw, 18, 16) << 5) | bits(raw, 9, 5));
        return .{ .kind = .movi, .d = d, .q = q, .k = c.replicate(fa.expandImm(u16, imm8), 16), .fp16 = 2 };
    }
    // AdvSIMD modified immediate: MOVI, MVNI (not ORR/BIC, not FMOV half)
    if (raw & 0x9ff8_0c00 == 0x0f00_0400) {'''),
    ('''    // ftype 00 or 01 (bit 23 clear), M = S = 0, bit 21 set
    if (raw & 0x7fa0_0000 != 0x1e20_0000) return null;''',
     '''    // Scalar FP16 fast inline ops (ftype 11): FMOV/FABS/FNEG (reg), FMOV (imm), FCSEL
    if (raw & 0xffe0_0000 == 0x1ee0_0000) {
        if (bits(raw, 14, 10) == 0b10000) {
            const opc = bits(raw, 20, 15);
            if (opc <= 2) return .{ .kind = .fmov1, .d = d, .n = n, .h = 2, .op = @intCast(opc), .raw = raw, .fp16 = 1 };
        }
        if (bits(raw, 12, 10) == 0b100 and bits(raw, 9, 5) == 0) {
            const imm8: u8 = @intCast(bits(raw, 20, 13));
            return .{ .kind = .fimm, .d = d, .h = 2, .k = fa.expandImm(u16, imm8), .raw = raw, .fp16 = 1 };
        }
        if (bits(raw, 11, 10) == 0b11) {
            return .{ .kind = .fcsel, .d = d, .n = n, .m = m, .h = 2, .k = ops.condMask(@intCast(bits(raw, 15, 12))), .raw = raw, .fp16 = 1 };
        }
        return null;
    }
    // ftype 00 or 01 (bit 23 clear), M = S = 0, bit 21 set
    if (raw & 0x7fa0_0000 != 0x1e20_0000) return null;'''),
    ('''pub fn enabled(e: *Emit, f: Fast) bool {
    return switch (f.kind) {
        .pauth_nop, .xpac, .pauth_br, .ldraa => c.implemented & c.featureBit(.paca) != 0 and e.cpu().priv.a64.isa & c.featureBit(.paca) != 0,
        else => true,
    };
}''',
     '''pub fn enabled(e: *Emit, f: Fast) bool {
    if (f.fp16 == 1) return e.cpu().priv.a64.isa & c.featureBit(.fphp) != 0;
    if (f.fp16 == 2) return e.cpu().priv.a64.isa & c.featureBit(.asimdhp) != 0;
    return switch (f.kind) {
        .pauth_nop, .xpac, .pauth_br, .ldraa => c.implemented & c.featureBit(.paca) != 0 and e.cpu().priv.a64.isa & c.featureBit(.paca) != 0,
        else => true,
    };
}'''),
    ('''        .msr_fp => {
            e.get(jc.l_x);
            e.addr();
            cm.get(e, xs(f.n));
            e.k64(if (f.h == 0) c.FPCR_MASK else c.FPSR_MASK);
            e.op(W.i64_and);
            e.mem(W.i64_store32, 2, fpcr_off + 4 * @as(u64, f.h));
        },''',
     '''        .msr_fp => {
            const fpcr_m: u64 = c.FPCR_MASK | (if (e.cpu().priv.a64.isa & (c.featureBit(.fphp) | c.featureBit(.asimdhp)) != 0) @as(u64, c.FPCR_FZ16) else 0);
            e.get(jc.l_x);
            e.addr();
            cm.get(e, xs(f.n));
            e.k64(if (f.h == 0) fpcr_m else c.FPSR_MASK);
            e.op(W.i64_and);
            e.mem(W.i64_store32, 2, fpcr_off + 4 * @as(u64, f.h));
        },'''),
    ('''        .fmov1 => {
            const sign: u64 = if (f.h == 1) 1 << 63 else 1 << 31;
            cm.get(e, vlo(f.n));
            if (f.h == 0) andMask(e, 0xffff_ffff);
            switch (f.op) {
                1 => andMask(e, ~sign),
                2 => {
                    e.k64(sign);
                    e.op(W.i64_xor);
                },
                else => {},
            }
            cm.setScalar(e, vlo(f.d));
        },''',
     '''        .fmov1 => {
            const sign: u64 = if (f.h == 1) 1 << 63 else if (f.h == 2) 1 << 15 else 1 << 31;
            cm.get(e, vlo(f.n));
            if (f.h == 0) andMask(e, 0xffff_ffff) else if (f.h == 2) andMask(e, 0xffff);
            switch (f.op) {
                1 => andMask(e, ~sign),
                2 => {
                    e.k64(sign);
                    e.op(W.i64_xor);
                },
                else => {},
            }
            cm.setScalar(e, vlo(f.d));
        },'''),
    ('''        .fcsel => {
            const m: u64 = if (f.h == 1) ~@as(u64, 0) else 0xffff_ffff;''',
     '''        .fcsel => {
            const m: u64 = if (f.h == 1) ~@as(u64, 0) else if (f.h == 2) 0xffff else 0xffff_ffff;'''),
])

# 11. src/a64/tests_excl.zig: update ID_AA64PFR0_EL1 & FPCR_MASK assertions when FP16 features are enabled
edit('src/a64/tests_excl.zig', [
    ('''    try t.expectEqual(@as(u64, 0), m.regs.x[2]);
    try t.expectEqual(@as(u64, 0x11), m.regs.x[3]);''',
     '''    try t.expectEqual(@as(u64, 0), m.regs.x[2]);
    try t.expectEqual(@as(u64, 0x0011_0011), m.regs.x[3]);'''),
    ('    try t.expectEqual(@as(u64, 0x07c0_0000), m.regs.x[10]); // AHP, DN, FZ, RMode',
     '    try t.expectEqual(@as(u64, 0x07c8_0000), m.regs.x[10]); // AHP, DN, FZ, RMode, FZ16'),
])

# 12. src/a64/tests.zig: update FPCR_MASK and pre-v8.2 FP16 illegal-list assertions
edit('src/a64/tests.zig', [
    ('    try t.expectEqual(@as(u64, 0x9abc_def0 & c.FPCR_MASK), m.regs.x[8]);',
     '    try t.expectEqual(@as(u64, 0x9abc_def0 & (c.FPCR_MASK | c.FPCR_FZ16)), m.regs.x[8]);'),
    ('''    // fadd (half precision): FP16 arithmetic is not ARMv8.0
    for ([_]u32{0x1ee22800}) |w| {''',
     '''    // fadd with ftype=10: unallocated in all ARMv8 revisions
    for ([_]u32{0x1ea22800}) |w| {'''),
    ('        0x0f00fc00, // fmov .4h (FEAT_FP16)\n', ''),
])

# 13. Append FP16 comprehensive unit + JIT lockstep tests
with (target / 'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n' + Path('kw-v4-fp16-test.zig').read_text())
