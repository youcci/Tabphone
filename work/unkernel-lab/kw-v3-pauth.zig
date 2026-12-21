// SPDX-License-Identifier: GPL-2.0-or-later
//! ARMv8.3-A Pointer Authentication (FEAT_PAuth, QARMA5, 48-bit user VA).
//!
//! When the thread's key-enable bit (`state.Priv.pac_enabled`, controlled by
//! Linux PR_PAC_SET_ENABLED_KEYS) is clear, ARMv8.3-A specifies that PAC*
//! leaves the pointer unchanged and AUT*/RETAA/RETAB/BRAA*/BLRAA*/LDRAA/LDRAB
//! skip authentication without trapping. When enabled, genuine QARMA-64 (5
//! rounds, matching the Arm ARM ComputePAC specification) signs and
//! authenticates pointers using the thread's 128-bit keys.

const std = @import("std");
const c = @import("common.zig");

/// Key indices matching Linux PR_PAC_AP{IA,IB,DA,DB}KEY (bits 0..3).
pub const Key = enum(u2) { ia = 0, ib = 1, da = 2, db = 3 };

pub inline fn keyEnabled(s: c.St, key: Key) bool {
    return (s.priv().pac_enabled & (@as(u32, 1) << @intFromEnum(key))) != 0;
}

/// Strip PAC bits from a 48-bit user VA (TBI0=1 for data, TBI0=0 for insn).
pub inline fn strip(val: u64, is_data: bool) u64 {
    const ext = (val >> 55) & 1 != 0;
    if (is_data) {
        return if (ext) val | 0x00ff_0000_0000_0000 else val & 0xff00_ffff_ffff_ffff;
    }
    return if (ext) val | 0xffff_0000_0000_0000 else val & 0x0000_ffff_ffff_ffff;
}

/// Sign `val` with `mod` under `key`.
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
}

inline fn keyPair(s: c.St, key: Key) [2]u64 {
    const base: usize = @as(usize, @intFromEnum(key)) * 2;
    return .{ s.priv().pac_keys[base], s.priv().pac_keys[base + 1] };
}

// ---- QARMA-64 (5 rounds, Arm ARM ComputePAC) -----------------------------------

const sbox = [16]u4{ 11, 6, 8, 15, 12, 0, 9, 14, 3, 7, 4, 5, 13, 2, 1, 10 };
const inv_sbox = [16]u4{ 5, 14, 13, 8, 10, 11, 1, 9, 2, 6, 15, 0, 4, 12, 7, 3 };
const perm = [16]u4{ 0, 11, 6, 13, 10, 1, 12, 7, 5, 14, 3, 8, 15, 4, 9, 2 };
const inv_perm = [16]u4{ 0, 5, 15, 10, 13, 8, 2, 7, 11, 14, 4, 1, 6, 3, 9, 12 };
const rc = [8]u64{
    0x0000_0000_0000_0000, 0x1319_8a2e_0370_7344,
    0xa409_3822_299f_31d0, 0x082e_fa98_ec4e_6c89,
    0x4528_21e6_38d0_1377, 0xbe54_66cf_34e9_0c6c,
    0x3f84_d5b5_b547_0917, 0x9216_d5d9_8979_fb1b,
};
const alpha: u64 = 0xc0ac_29b7_c97c_50dd;

fn makeSbox256(comptime box: [16]u4) [256]u8 {
    var lut: [256]u8 = undefined;
    for (0..256) |i| {
        lut[i] = @as(u8, box[i & 0xf]) | (@as(u8, box[i >> 4]) << 4);
    }
    return lut;
}

const sbox256 = makeSbox256(sbox);
const inv_sbox256 = makeSbox256(inv_sbox);

inline fn subCells(x: u64, comptime lut: [256]u8) u64 {
    return @as(u64, lut[@as(u8, @truncate(x))]) |
        (@as(u64, lut[@as(u8, @truncate(x >> 8))]) << 8) |
        (@as(u64, lut[@as(u8, @truncate(x >> 16))]) << 16) |
        (@as(u64, lut[@as(u8, @truncate(x >> 24))]) << 24) |
        (@as(u64, lut[@as(u8, @truncate(x >> 32))]) << 32) |
        (@as(u64, lut[@as(u8, @truncate(x >> 40))]) << 40) |
        (@as(u64, lut[@as(u8, @truncate(x >> 48))]) << 48) |
        (@as(u64, lut[@as(u8, @truncate(x >> 56))]) << 56);
}

inline fn shuffleCells(x: u64, comptime p: [16]u4) u64 {
    var out: u64 = 0;
    inline for (0..16) |i| {
        const nib = (x >> (4 * @as(u6, p[i]))) & 0xf;
        out |= nib << (4 * i);
    }
    return out;
}

inline fn rotRow1(r: u64) u64 {
    return ((r << 1) & 0xeeee) | ((r >> 3) & 0x1111);
}

inline fn rotRow2(r: u64) u64 {
    return ((r << 2) & 0xcccc) | ((r >> 2) & 0x3333);
}

inline fn mixCols(x: u64) u64 {
    const r0 = (x >> 48) & 0xffff;
    const r1 = (x >> 32) & 0xffff;
    const r2 = (x >> 16) & 0xffff;
    const r3 = x & 0xffff;
    const r0_1 = rotRow1(r0);
    const r0_2 = rotRow2(r0);
    const r1_1 = rotRow1(r1);
    const r1_2 = rotRow2(r1);
    const r2_1 = rotRow1(r2);
    const r2_2 = rotRow2(r2);
    const r3_1 = rotRow1(r3);
    const r3_2 = rotRow2(r3);
    const t0 = r1_1 ^ r2_2 ^ r3_1;
    const t1 = r0_1 ^ r2_1 ^ r3_2;
    const t2 = r0_2 ^ r1_1 ^ r3_1;
    const t3 = r0_1 ^ r1_2 ^ r2_1;
    return (t0 << 48) | (t1 << 32) | (t2 << 16) | t3;
}

// SWAR LFSR masks for tweak nibbles i in {0, 1, 3, 4, 8, 11, 13}.
const lfsr_nib_mask: u64 = 0x00f0_f00f_000f_f0ff;
const lfsr_b0_mask: u64 = 0x0010_1001_0001_1011;
const lfsr_hi3_mask: u64 = 0x00e0_e00e_000e_e0ee;
const lfsr_lo3_mask: u64 = 0x0070_7007_0007_7077;

inline fn tweakUpdate(t: u64) u64 {
    // Permute nibbles per tweak_perm = {6,5,14,15, 0,1,2,3, 7,12,13,4, 8,9,10,11}.
    const p: u64 =
        ((t >> 24) & 0x0000_0000_0000_000f) | // i=0 <- 6
        ((t >> 16) & 0x0000_0000_0000_00f0) | // i=1 <- 5
        ((t >> 48) & 0x0000_0000_0000_ff00) | // i=2,3 <- 14,15
        ((t & 0x0000_0000_0000_ffff) << 16) | // i=4..7 <- 0..3
        ((t & 0x0000_0000_f000_0000) << 4) | // i=8 <- 7
        ((t >> 12) & 0x0000_0ff0_0000_0000) | // i=9,10 <- 12,13
        ((t & 0x0000_0000_000f_0000) << 28) | // i=11 <- 4
        ((t & 0x0000_ffff_0000_0000) << 16); // i=12..15 <- 8..11
    const m = p & lfsr_nib_mask;
    const top = ((m ^ (m >> 1)) & lfsr_b0_mask) << 3;
    const rest = (m >> 1) & lfsr_lo3_mask;
    return (p & ~lfsr_nib_mask) | top | rest;
}

inline fn tweakInvUpdate(t: u64) u64 {
    const m = t & lfsr_nib_mask;
    const b0 = ((m >> 3) ^ m) & lfsr_b0_mask;
    const rest = (m << 1) & lfsr_hi3_mask;
    const u = (t & ~lfsr_nib_mask) | rest | b0;
    // Inverse of tweak_perm: dst[tweak_perm[i]] = src[i].
    return ((u >> 16) & 0x0000_0000_0000_ffff) | // 0..3 <- 4..7
        ((u >> 28) & 0x0000_0000_000f_0000) | // 4 <- 11
        ((u & 0x0000_0000_0000_00f0) << 16) | // 5 <- 1
        ((u & 0x0000_0000_0000_000f) << 24) | // 6 <- 0
        ((u >> 4) & 0x0000_0000_f000_0000) | // 7 <- 8
        ((u >> 16) & 0x0000_ffff_0000_0000) | // 8..11 <- 12..15
        ((u & 0x0000_0ff0_0000_0000) << 12) | // 12,13 <- 9,10
        ((u & 0x0000_0000_0000_ff00) << 48); // 14,15 <- 2,3
}

pub fn computePac(data: u64, modifier: u64, key0: u64, key1: u64) u64 {
    const w0 = key0;
    const w1 = ((key0 >> 1) | (key0 << 63)) ^ (key0 >> 63);
    const k0 = key1;
    const k1 = key1 ^ alpha;
    var s = data ^ w0;
    var t = modifier;
    inline for (0..5) |i| {
        s ^= k0 ^ t ^ rc[i];
        if (i != 0) s = mixCols(shuffleCells(s, perm));
        s = subCells(s, sbox256);
        t = tweakUpdate(t);
    }
    s ^= k0 ^ t ^ rc[5];
    s = shuffleCells(s, perm);
    s = subCells(s, sbox256);
    s = mixCols(s);
    s = subCells(s, inv_sbox256);
    s = shuffleCells(s, inv_perm);
    s ^= k1 ^ t ^ rc[5];
    inline for (0..5) |j| {
        const i = 4 - j;
        t = tweakInvUpdate(t);
        s = subCells(s, inv_sbox256);
        if (i != 0) s = shuffleCells(mixCols(s), inv_perm);
        s ^= k1 ^ t ^ rc[i];
    }
    return s ^ w1;
}

/// DP 1-source PAuth (opcode2 = 1): PAC*, AUT*, XPACI, XPACD.
pub fn execOneSource(s: c.St, inst: u32) c.Exit {
    if (!c.has(s, .paca) or !c.bit(inst, 31) or c.bit(inst, 29)) return c.ill(s, inst);
    const opc = c.bits(inst, 15, 10);
    const rn = c.rn(inst);
    const rd = c.rd(inst);
    const v = c.xr(s, rd);
    const res: u64 = switch (opc) {
        0 => addPac(s, v, c.xsp(s, rn), .ia, false),
        1 => addPac(s, v, c.xsp(s, rn), .ib, false),
        2 => addPac(s, v, c.xsp(s, rn), .da, true),
        3 => addPac(s, v, c.xsp(s, rn), .db, true),
        4 => authPac(s, v, c.xsp(s, rn), .ia, false),
        5 => authPac(s, v, c.xsp(s, rn), .ib, false),
        6 => authPac(s, v, c.xsp(s, rn), .da, true),
        7 => authPac(s, v, c.xsp(s, rn), .db, true),
        8 => if (rn == 31) addPac(s, v, 0, .ia, false) else return c.ill(s, inst),
        9 => if (rn == 31) addPac(s, v, 0, .ib, false) else return c.ill(s, inst),
        10 => if (rn == 31) addPac(s, v, 0, .da, true) else return c.ill(s, inst),
        11 => if (rn == 31) addPac(s, v, 0, .db, true) else return c.ill(s, inst),
        12 => if (rn == 31) authPac(s, v, 0, .ia, false) else return c.ill(s, inst),
        13 => if (rn == 31) authPac(s, v, 0, .ib, false) else return c.ill(s, inst),
        14 => if (rn == 31) authPac(s, v, 0, .da, true) else return c.ill(s, inst),
        15 => if (rn == 31) authPac(s, v, 0, .db, true) else return c.ill(s, inst),
        16 => if (rn == 31) strip(v, false) else return c.ill(s, inst), // XPACI
        17 => if (rn == 31) strip(v, true) else return c.ill(s, inst), // XPACD
        else => return c.ill(s, inst),
    };
    c.setX(s, rd, res);
    return .next;
}

/// PACGA Xd, Xn, Xm (FEAT_PAuth generic key, APGAKey_EL1).
/// Always enabled when FEAT_PAuth generic is present (not gated on SCTLR_EL1.En*).
pub fn execPacga(s: c.St, inst: u32) c.Exit {
    if (!c.has(s, .pacg)) return c.ill(s, inst);
    const val = c.xr(s, c.rn(inst));
    const mod = c.xsp(s, c.rm(inst));
    const pac = computePac(val, mod, s.priv().pac_keys[8], s.priv().pac_keys[9]);
    c.setX(s, c.rd(inst), pac & 0xffff_ffff_0000_0000);
    return .next;
}

/// Authenticated branch: RETAA, RETAB, BRAA[Z], BRAB[Z], BLRAA[Z], BLRAB[Z].
pub fn execBranch(s: c.St, inst: u32) c.Exit {
    if (!c.has(s, .paca)) return c.ill(s, inst);
    if (inst == 0xd65f_0bff or inst == 0xd65f_0fff) {
        const key: Key = if (c.bit(inst, 10)) .ib else .ia;
        const target = authPac(s, c.xr(s, 30), c.xsp(s, 31), key, false);
        return c.jump(s, target);
    }
    const z = c.bit(inst, 24);
    const opc = c.bits(inst, 23, 21); // 0 = BR, 1 = BLR
    if (opc > 1 or c.bits(inst, 20, 16) != 0x1f or c.bits(inst, 15, 11) != 1) return c.ill(s, inst);
    const rm = c.rd(inst); // bits 4..0
    if (!z and rm != 31) return c.ill(s, inst);
    const key: Key = if (c.bit(inst, 10)) .ib else .ia;
    const mod = if (z) c.xsp(s, rm) else 0;
    const target = authPac(s, c.xr(s, c.rn(inst)), mod, key, false);
    if (opc == 1) s.r.x[30] = s.r.pc +% 4;
    return c.jump(s, target);
}

/// LDRAA / LDRAB: 1111 1000 M S 1 imm9 W 1 Rn Rt (DA / DB keys).
pub fn execLdraa(s: c.St, inst: u32) c.Error!c.Exit {
    if (!c.has(s, .paca)) return c.ill(s, inst);
    const key: Key = if (c.bit(inst, 23)) .db else .da;
    const sbit: u64 = @intFromBool(c.bit(inst, 22));
    const imm9: u64 = c.bits(inst, 20, 12);
    const off = c.sextN((sbit << 9) | imm9, 10) << 3;
    const wb = c.bit(inst, 11);
    const n = c.rn(inst);
    const t = c.rd(inst);
    const auth = authPac(s, c.xsp(s, n), 0, key, true);
    const va = auth +% off;
    const val = try c.load(s, u64, va);
    if (wb) c.setXsp(s, n, va);
    c.setX(s, t, val);
    return .next;
}

/// PAuth hint instructions (CRn = 2): PACIAZ/IASP/IBZ/IBSP/IA1716/IB1716,
/// AUTIAZ/IASP/IBZ/IBSP/IA1716/IB1716, XPACLRI.
pub fn execHint(s: c.St, crm: u32, op2: u32) void {
    if (!c.has(s, .paca)) return; // Architectural NOP without FEAT_PAuth
    switch ((crm << 3) | op2) {
        (0 << 3) | 7 => c.setX(s, 30, strip(c.xr(s, 30), false)), // XPACLRI
        (1 << 3) | 0 => c.setX(s, 17, addPac(s, c.xr(s, 17), c.xr(s, 16), .ia, false)), // PACIA1716
        (1 << 3) | 2 => c.setX(s, 17, addPac(s, c.xr(s, 17), c.xr(s, 16), .ib, false)), // PACIB1716
        (1 << 3) | 4 => c.setX(s, 17, authPac(s, c.xr(s, 17), c.xr(s, 16), .ia, false)), // AUTIA1716
        (1 << 3) | 6 => c.setX(s, 17, authPac(s, c.xr(s, 17), c.xr(s, 16), .ib, false)), // AUTIB1716
        (3 << 3) | 0 => c.setX(s, 30, addPac(s, c.xr(s, 30), 0, .ia, false)), // PACIAZ
        (3 << 3) | 1 => c.setX(s, 30, addPac(s, c.xr(s, 30), c.xsp(s, 31), .ia, false)), // PACIASP
        (3 << 3) | 2 => c.setX(s, 30, addPac(s, c.xr(s, 30), 0, .ib, false)), // PACIBZ
        (3 << 3) | 3 => c.setX(s, 30, addPac(s, c.xr(s, 30), c.xsp(s, 31), .ib, false)), // PACIBSP
        (3 << 3) | 4 => c.setX(s, 30, authPac(s, c.xr(s, 30), 0, .ia, false)), // AUTIAZ
        (3 << 3) | 5 => c.setX(s, 30, authPac(s, c.xr(s, 30), c.xsp(s, 31), .ia, false)), // AUTIASP
        (3 << 3) | 6 => c.setX(s, 30, authPac(s, c.xr(s, 30), 0, .ib, false)), // AUTIBZ
        (3 << 3) | 7 => c.setX(s, 30, authPac(s, c.xr(s, 30), c.xsp(s, 31), .ib, false)), // AUTIBSP
        else => {},
    }
}

/// True if a hint encoding (op0=0, l=0, op1=3, crn=2, rt=31) is a PAuth hint.
pub inline fn isPacHint(inst: u32) bool {
    if (inst & 0xffff_f01f != 0xd503_201f) return false;
    const imm = (inst >> 5) & 0x7f;
    return imm == 7 or imm == 8 or imm == 10 or imm == 12 or imm == 14 or (imm >= 24 and imm <= 31);
}

