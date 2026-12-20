# SPDX-License-Identifier: GPL-2.0-or-later
"""Layer Tabphone v3 ISA & JIT wins on kw-cache.py:
- ARMv8.3-A FEAT_LRCPC (LDAPR{B,H}), FEAT_JSCVT (FJCVTZS), FEAT_PAuth (QARMA5 + PR_PAC_SET_ENABLED_KEYS)
- Inline JIT for MSR NZCV/FPCR/FPSR, MRS CNTFRQ/CTR/TPIDRRO/CNTVCT_EL0, DC CVAC/CVAU/CIVAC, XPACI/XPACD, RETAA/RETAB/BRAA*/BLRAA*/LDRAA/LDRAB
- Single module-prologue guard for disabled PAuth keys (zero per-op cost on PACIBSP/AUTIBSP/RETAB)
- Fast chainOut (omit grow checks for closed modules, guard ref_bit store, single ninsn load) & pc-first lookupFast
- Physical-backing revalidation (kw-remap) and spare-slot warm neighbor packing (kw-near)
"""
from pathlib import Path
import shutil
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-cache.py', str(target)], check=True)
shutil.copyfile('kw-v3-pauth.zig', target / 'src/a64/pauth.zig')

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# 1. include/kw_emu.h: add KW_ISA_LRCPC, KW_ISA_JSCVT, KW_ISA_PACA, kw_set_pac_keys
edit('include/kw_emu.h', [
    ('#define KW_ISA_SHA3\t(1ULL << 7)\t/* EOR3, BCAX, RAX1, XAR (HWCAP_SHA3) */',
     '''#define KW_ISA_SHA3\t(1ULL << 7)\t/* EOR3, BCAX, RAX1, XAR (HWCAP_SHA3) */
#define KW_ISA_LRCPC\t(1ULL << 8)\t/* LDAPR, LDAPRH, LDAPRB (HWCAP_LRCPC) */
#define KW_ISA_JSCVT\t(1ULL << 9)\t/* FJCVTZS (HWCAP_JSCVT) */
#define KW_ISA_PACA\t(1ULL << 10)\t/* Pointer authentication address keys (HWCAP_PACA) */
#define KW_ISA_PACG\t(1ULL << 11)\t/* Pointer authentication generic key PACGA (HWCAP_PACG) */'''),
    ('void kw_host_reset(struct kw_cpu *cpu);',
     '''void kw_host_reset(struct kw_cpu *cpu);

/* Update the active thread's PAuth enabled-key mask (bits 0..3: IA/IB/DA/DB) and keys (IA..DB, GA). */
void kw_set_pac_keys(struct kw_cpu *cpu, uint32_t enabled, const uint64_t keys[10]);'''),
])

# 2. src/a64/state.zig: counter_base + PAuth per-CPU active key state
edit('src/a64/state.zig', [
    ('    stop_block: u64 = 0,\n};',
     '''    stop_block: u64 = 0,
    /// Set at JIT entry: cpu.icount + (start - left) + jl so inline MRS CNTVCT_EL0
    /// computes counter_base - l_jl - (b.ninsn - k) bit-exactly.
    counter_base: u64 = 0,
    /// Active thread's enabled PAuth keys mask (bits 0..3: IA, IB, DA, DB).
    pac_enabled: u32 = 0,
    _pac_pad: u32 = 0,
    /// Active thread's 5x128-bit PAuth keys (IA, IB, DA, DB, GA).
    pac_keys: [10]u64 = @splat(0),
};'''),
])

# 3. src/a64/common.zig: add lrcpc, jscvt, paca, pacg features
edit('src/a64/common.zig', [
    ('pub const Feature = enum(u6) { aes = 0, pmull = 1, sha1 = 2, sha2 = 3, crc32 = 4, lse = 5, sha512 = 6, sha3 = 7 };',
     'pub const Feature = enum(u6) { aes = 0, pmull = 1, sha1 = 2, sha2 = 3, crc32 = 4, lse = 5, sha512 = 6, sha3 = 7, lrcpc = 8, jscvt = 9, paca = 10, pacg = 11 };'),
    ('pub const implemented: u64 = featureBit(.aes) | featureBit(.pmull) | featureBit(.sha1) | featureBit(.sha2) | featureBit(.crc32) | featureBit(.lse) | featureBit(.sha512) | featureBit(.sha3);',
     'pub const implemented: u64 = featureBit(.aes) | featureBit(.pmull) | featureBit(.sha1) | featureBit(.sha2) | featureBit(.crc32) | featureBit(.lse) | featureBit(.sha512) | featureBit(.sha3) | featureBit(.lrcpc) | featureBit(.jscvt) | featureBit(.paca) | featureBit(.pacg);'),
])

# 4. src/a64/run.zig: assert new KW_ISA_* bits, export kw_set_pac_keys
edit('src/a64/run.zig', [
    ('''    for (.{ "aes", "pmull", "sha1", "sha2", "crc32", "lse", "sha512", "sha3" }, .{ kw_h.KW_ISA_AES, kw_h.KW_ISA_PMULL, kw_h.KW_ISA_SHA1, kw_h.KW_ISA_SHA2, kw_h.KW_ISA_CRC32, kw_h.KW_ISA_LSE, kw_h.KW_ISA_SHA512, kw_h.KW_ISA_SHA3 }) |name, v|
        std.debug.assert(c.featureBit(@field(c.Feature, name)) == v);
    std.debug.assert(@typeInfo(c.Feature).@"enum".fields.len == 8);''',
     '''    for (.{ "aes", "pmull", "sha1", "sha2", "crc32", "lse", "sha512", "sha3", "lrcpc", "jscvt", "paca", "pacg" }, .{ kw_h.KW_ISA_AES, kw_h.KW_ISA_PMULL, kw_h.KW_ISA_SHA1, kw_h.KW_ISA_SHA2, kw_h.KW_ISA_CRC32, kw_h.KW_ISA_LSE, kw_h.KW_ISA_SHA512, kw_h.KW_ISA_SHA3, kw_h.KW_ISA_LRCPC, kw_h.KW_ISA_JSCVT, kw_h.KW_ISA_PACA, kw_h.KW_ISA_PACG }) |name, v|
        std.debug.assert(c.featureBit(@field(c.Feature, name)) == v);
    std.debug.assert(@typeInfo(c.Feature).@"enum".fields.len == 12);'''),
    ('    @export(&kw_host_reset, .{ .name = "kw_host_reset" });',
     '    @export(&kw_host_reset, .{ .name = "kw_host_reset" });\n    @export(&kw_set_pac_keys, .{ .name = "kw_set_pac_keys" });'),
    ('''fn kw_host_reset(cpu: *Cpu) callconv(.c) void {
    kwemu.hostReset(cpu);
    tier.epochInit(cpu);
}''',
     '''fn kw_host_reset(cpu: *Cpu) callconv(.c) void {
    kwemu.hostReset(cpu);
    tier.epochInit(cpu);
}
pub fn setPacKeys(cpu: *Cpu, enabled: u32, keys: ?[*]const u64) void {
    const mask = enabled & 0xf;
    cpu.priv.a64.pac_enabled = mask;
    if (keys) |k| {
        const dst: [*]volatile u64 = &cpu.priv.a64.pac_keys;
        if (mask != 0) {
            for (0..10) |i| dst[i] = k[i];
        } else {
            // Address keys disabled; still sync APGAKey (PACGA is always active).
            dst[8] = k[8];
            dst[9] = k[9];
        }
    }
}
fn kw_set_pac_keys(cpu: *Cpu, enabled: u32, keys: ?[*]const u64) callconv(.c) void {
    setPacKeys(cpu, enabled, keys);
}'''),
])

# 5. src/a64/lse.zig: FEAT_LRCPC LDAPR/LDAPRH/LDAPRB
edit('src/a64/lse.zig', [
    ('''pub fn atomicOp(s: c.St, inst: u32) c.Error!c.Exit {
    if (!c.has(s, .lse) or c.bit(inst, 26) or c.bit(inst, 25)) return c.ill(s, inst);''',
     '''pub fn atomicOp(s: c.St, inst: u32) c.Error!c.Exit {
    if (inst & 0x3fff_fc00 == 0x38bf_c000) {
        if (!c.has(s, .lrcpc)) return c.ill(s, inst);
        return excl.loadAcquire(s, @intCast(c.bits(inst, 31, 30)), c.rn(inst), c.rd(inst));
    }
    if (!c.has(s, .lse) or c.bit(inst, 26) or c.bit(inst, 25)) return c.ill(s, inst);'''),
])

# 6. src/a64/fp.zig: FEAT_JSCVT FJCVTZS Wd, Dn
edit('src/a64/fp.zig', [
    ('''    if (opcode == 6 or opcode == 7) {
        // FMOV (general): to general register (6) or from it (7)
        const to_gpr = opcode == 6;
        switch ((@as(u32, @intFromBool(sf)) << 4) | (ftype << 2) | rm) {
            0b0_00_00 => if (to_gpr) c.setX(s, d, c.vs(s, n)) else c.setVs(s, d, c.wr(s, n)),
            0b1_01_00 => if (to_gpr) c.setX(s, d, c.vd(s, n)) else c.setVd(s, d, c.xr(s, n)),
            0b1_10_01 => if (to_gpr) c.setX(s, d, c.lane(u64, c.vq(s, n), 1)) else c.setVq(s, d, c.setLane(u64, c.vq(s, d), 1, c.xr(s, n))),
            else => return c.ill(s, inst), // half precision (FEAT_FP16), FJCVTZS, unallocated
        }
        return .next;
    }''',
     '''    if (opcode == 6 or opcode == 7) {
        if (opcode == 6 and !sf and ftype == 1 and rm == 3) {
            if (!c.has(s, .jscvt)) return c.ill(s, inst);
            fjcvtzs(s, d, n);
            return .next;
        }
        // FMOV (general): to general register (6) or from it (7)
        const to_gpr = opcode == 6;
        switch ((@as(u32, @intFromBool(sf)) << 4) | (ftype << 2) | rm) {
            0b0_00_00 => if (to_gpr) c.setX(s, d, c.vs(s, n)) else c.setVs(s, d, c.wr(s, n)),
            0b1_01_00 => if (to_gpr) c.setX(s, d, c.vd(s, n)) else c.setVd(s, d, c.xr(s, n)),
            0b1_10_01 => if (to_gpr) c.setX(s, d, c.lane(u64, c.vq(s, n), 1)) else c.setVq(s, d, c.setLane(u64, c.vq(s, d), 1, c.xr(s, n))),
            else => return c.ill(s, inst), // half precision (FEAT_FP16), unallocated
        }
        return .next;
    }'''),
    ('/// FCVT*[SU], FCVTZ[SU] (fixed point): Sn or Dn to Wd or Xd.',
     '''/// FJCVTZS Wd, Dn (FEAT_JSCVT): truncate double to signed 32-bit integer
/// modulo 2^32; Z = 1 iff exact (negative zero is inexact).
fn fjcvtzs(s: c.St, d: u32, n: u32) void {
    const bits = get(u64, s, n);
    const exponent: u32 = @intCast((bits >> 52) & 0x7ff);
    const fraction = bits & ((@as(u64, 1) << 52) - 1);
    const negative = (bits >> 63) != 0;
    var result: u32 = 0;
    var fl: u32 = 0;
    var exact = bits == 0;
    if (exponent == 0x7ff) {
        fl = c.FPSR_IOC;
    } else if (exponent < 1023) {
        if (exponent != 0 or fraction != 0) {
            fl = if (exponent == 0 and (fpcr(s) & c.FPCR_FZ) != 0) c.FPSR_IDC else c.FPSR_IXC;
        }
    } else {
        const shift = exponent - 1023;
        const sig = (@as(u64, 1) << 52) | fraction;
        var mag: u64 = 0;
        var integral = true;
        if (shift < 52) {
            const right: u6 = @intCast(52 - shift);
            mag = sig >> right;
            integral = (sig & ((@as(u64, 1) << right) - 1)) == 0;
        } else if (shift < 84) {
            mag = sig << @intCast(shift - 52);
        }
        result = @truncate(if (negative) 0 -% mag else mag);
        const in_range = shift <= 31 and mag <= (if (negative) @as(u64, 0x8000_0000) else @as(u64, 0x7fff_ffff));
        fl = if (!in_range) c.FPSR_IOC else if (!integral) c.FPSR_IXC else 0;
        exact = fl == 0;
    }
    raise(s, fl);
    c.setX(s, d, result);
    s.r.nzcv = if (exact) c.Z else 0;
}

/// FCVT*[SU], FCVTZ[SU] (fixed point): Sn or Dn to Wd or Xd.'''),
    # Update existing fp.zig test: 0x1e7e0000 is now gated on FEAT_JSCVT
    ('        0x1e7e0000, // fjcvtzs w0, d0 (FEAT_JSCVT)\n', ''),
])

# 7. src/a64/branch.zig: PAuth branches, hints, ID_AA64ISAR1_EL1
edit('src/a64/branch.zig', [
    ('const core = @import("../cpu/core.zig");',
     'const core = @import("../cpu/core.zig");\nconst pauth = @import("pauth.zig");'),
    ('''fn branchReg(s: c.St, inst: u32) c.Exit {
    // opc<24:21> op2<20:16> = 11111, op3<15:10> = 0, op4<4:0> = 0
    if (inst & 0x001f_fc1f != 0x001f_0000) return c.ill(s, inst);''',
     '''fn branchReg(s: c.St, inst: u32) c.Exit {
    // opc<24:21> op2<20:16> = 11111, op3<15:10> = 0, op4<4:0> = 0
    if (inst & 0x001f_fc1f != 0x001f_0000) return pauth.execBranch(s, inst);'''),
    ('            2 => return .next,',
     '            2 => {\n                pauth.execHint(s, crm, op2);\n                return .next;\n            },'),
    ('''pub fn idReg(s: c.St, crm: u32, op2: u32) u64 {
    return switch ((crm << 3) | op2) {
        (4 << 3) | 0 => id_aa64pfr0,
        (5 << 3) | 0 => id_aa64dfr0,
        (6 << 3) | 0 => idAa64isar0(s),
        (7 << 3) | 0 => id_aa64mmfr0,
        else => 0,
    };
}''',
     '''pub fn idAa64isar1(s: c.St) u64 {
    var v: u64 = 0;
    if (c.has(s, .paca)) v |= 1 << 4; // APA = 1 (QARMA5)
    if (c.has(s, .jscvt)) v |= 1 << 12; // JSCVT = 1
    if (c.has(s, .lrcpc)) v |= 1 << 20; // LRCPC = 1
    if (c.has(s, .pacg)) v |= 1 << 24; // GPA = 1 (QARMA5)
    return v;
}

pub fn idReg(s: c.St, crm: u32, op2: u32) u64 {
    return switch ((crm << 3) | op2) {
        (4 << 3) | 0 => id_aa64pfr0,
        (5 << 3) | 0 => id_aa64dfr0,
        (6 << 3) | 0 => idAa64isar0(s),
        (6 << 3) | 1 => idAa64isar1(s),
        (7 << 3) | 0 => id_aa64mmfr0,
        else => 0,
    };
}'''),
])

# 8. src/a64/dp_reg.zig: PAuth 1-source (PAC*, AUT*, XPACI, XPACD) + 2-source PACGA
edit('src/a64/dp_reg.zig', [
    ('const addSub = @import("dp_imm.zig").addSub;',
     'const addSub = @import("dp_imm.zig").addSub;\nconst pauth = @import("pauth.zig");'),
    ('''fn oneSource(s: c.St, inst: u32) c.Exit {
    const sf = c.bit(inst, 31);
    if (c.bit(inst, 29) or c.bits(inst, 20, 16) != 0) return c.ill(s, inst); // PAC (opcode2 = 1), unallocated''',
     '''fn oneSource(s: c.St, inst: u32) c.Exit {
    const sf = c.bit(inst, 31);
    if (c.bits(inst, 20, 16) == 1) return pauth.execOneSource(s, inst);
    if (c.bit(inst, 29) or c.bits(inst, 20, 16) != 0) return c.ill(s, inst); // unallocated'''),
    ('        else => return c.ill(s, inst), // MTE, PACGA',
     '        12 => if (sf) return pauth.execPacga(s, inst) else return c.ill(s, inst),\n        else => return c.ill(s, inst), // MTE'),
])

# 9. src/a64/ldst.zig: LDRAA / LDRAB
edit('src/a64/ldst.zig', [
    ('const lse = @import("lse.zig");',
     'const lse = @import("lse.zig");\nconst pauth = @import("pauth.zig");'),
    ('    } else if (c.bits(inst, 11, 10) == 2) .regoff else return c.ill(s, inst); // LDRAA/LDRAB',
     '    } else if (c.bits(inst, 11, 10) == 2) .regoff else if (inst & 0xff20_0400 == 0xf820_0400) return pauth.execLdraa(s, inst) else return c.ill(s, inst);'),
])

# 10. src/a64/ops.zig: tag PAuth hints in .nop (key_bit in d, raw in imm) and keep XPACLRI generic
edit('src/a64/ops.zig', [
    ('            if (crn == 2) return nop(); // hints',
     '''            if (crn == 2) {
                if (crm == 0 and op2 == 7) return generic(inst, pc, false); // XPACLRI
                const key_bit: u8 = if (crm == 3)
                    (if (op2 & 2 == 0) 1 else 2)
                else if (crm == 1 and (op2 & 1) == 0)
                    (if (op2 & 2 == 0) 1 else 2)
                else
                    0;
                if (key_bit != 0) return mk(.nop, 0, 0, 0, key_bit, 0, 0, 0, inst);
                return nop(); // plain hints
            }'''),
])

# 11. src/a64/opexec.zig: handle PAuth hints in .nop and .jump in execGeneric
edit('src/a64/opexec.zig', [
    ('        .jump => unreachable, // every A64 branch has its own op',
     '        .jump => .done, // PAuth branches (RETAA/RETAB/BRAA*/BLRAA*)'),
    ('        .nop => return .cont,',
     '''        .nop => {
            const pm: u32 = @truncate(fld(w, 4));
            if (pm != 0 and (cpu.priv.a64.pac_enabled & pm) != 0)
                @call(.never_inline, execPacHint, .{ cpu, x, @as(u32, @truncate(imm)) });
            return .cont;
        },'''),
    ('/// RBIT, REV16, REV32, REV, CLZ, CLS (dp_reg\'s semantics).',
     '''noinline fn execPacHint(cpu: *Cpu, x: [*]u64, raw: u32) void {
    const regs: *Regs = @ptrCast(@alignCast(x));
    const s: c.St = .{ .r = regs, .h = &cpu.priv.hart, .m = cpu };
    @import("pauth.zig").execHint(s, (raw >> 8) & 15, (raw >> 5) & 7);
}

/// RBIT, REV16, REV32, REV, CLZ, CLS (dp_reg\'s semantics).'''),
])

# 12. src/a64/tier.zig: kw-remap validate(cpu, b, host) + counter_base at JIT entry
edit('src/a64/tier.zig', [
    ('''    /// Same raw words at the same pcs (pc, host address: checked by the caller).
    pub fn validate(cpu: *Cpu, b: *const Block) bool {
        const page = b.host & ~page_mask;''',
     '''    /// Compare the current executable page in decoded control-flow order.
    /// The former page may already be gone. Never read through b.host.
    pub fn validate(cpu: *Cpu, b: *const Block, host: u64) bool {
        const page = host & ~page_mask;'''),
    ('''                const jl = @min(left, jc.max_jl);
                const ret = jc.enter(cpu, blk, x, jl);''',
     '''                const jl = @min(left, jc.max_jl);
                cpu.priv.a64.counter_base = cpu.icount +% (start - left) +% jl;
                const ret = jc.enter(cpu, blk, x, jl);'''),
])

# 13. src/emu/kwemu.zig: kw-remap revalidation across physical backing changes
edit('src/emu/kwemu.zig', [
    ('D.validate(cpu, b) bool          same raw instruction bits as decoded',
     'D.validate(cpu, b, host) bool    same raw words in the current executable mapping'),
    ('            if (b.pc == pc and b.host == host and b.op != op_gone and D.validate(self, b)) {',
     '''            // execHost checked the *current* mapping's execute permission.
            // Keep a decoded/compiled block only after comparing every raw
            // word on that mapping. No generated code embeds a host page.
            if (b.pc == pc and b.op != op_gone and D.validate(self, b, host)) {
                b.host = host;'''),
])

# 14. src/a64/jit/alu.zig: propagate pauth_mask from tagged .nop hints
edit('src/a64/jit/alu.zig', [
    ('        .nop => .{},',
     '        .nop => .{ .pauth_mask = o.d },'),
])

# 15. src/a64/jit/atomic.zig: add LDAPR{B,H} (FEAT_LRCPC) + DC CVAC/CVAU/CIVAC inline tlb_r check
edit('src/a64/jit/atomic.zig', [
    ('pub const Kind = enum(u8) { ldar, stlr, ldxr, stxr, ldop, cas, clrex, dczva, barrier, isb };',
     'pub const Kind = enum(u8) { ldar, ldapr, stlr, ldxr, stxr, ldop, cas, clrex, dczva, dcclean, barrier, isb };'),
    ('    if (raw & 0xffff_ffe0 == 0xd50b_7420) return .{ .kind = .dczva, .size = 3, .t = t, .n = 31 }; // DC ZVA, Xt',
     '''    if (raw & 0xffff_ffe0 == 0xd50b_7420) return .{ .kind = .dczva, .size = 3, .t = t, .n = 31 }; // DC ZVA, Xt
    // DC CVAC (0x7a20), DC CVAU (0x7b20), DC CIVAC (0x7e20): read-permission probe
    if (raw & 0xffff_ffe0 == 0xd50b_7a20 or raw & 0xffff_ffe0 == 0xd50b_7b20 or raw & 0xffff_ffe0 == 0xd50b_7e20)
        return .{ .kind = .dcclean, .size = 0, .t = t, .n = 31 };
    // LDAPR, LDAPRH, LDAPRB (FEAT_LRCPC): size 111000 101 11111 1100 00 Rn Rt
    if (raw & 0x3fff_fc00 == 0x38bf_c000) return .{ .kind = .ldapr, .size = size, .t = t, .n = n };'''),
    ('''pub fn enabled(e: *Emit, a: A) bool {
    return switch (a.kind) {
        .ldop, .cas => c.implemented & c.featureBit(.lse) != 0 and e.cpu().priv.a64.isa & c.featureBit(.lse) != 0,
        else => true,
    };
}''',
     '''pub fn enabled(e: *Emit, a: A) bool {
    return switch (a.kind) {
        .ldop, .cas => c.implemented & c.featureBit(.lse) != 0 and e.cpu().priv.a64.isa & c.featureBit(.lse) != 0,
        .ldapr => c.implemented & c.featureBit(.lrcpc) != 0 and e.cpu().priv.a64.isa & c.featureBit(.lrcpc) != 0,
        else => true,
    };
}'''),
    ('        .clrex, .dczva, .barrier, .isb => Use{},',
     '        .clrex, .dczva, .dcclean, .barrier, .isb => Use{},'),
    ('        .ldar, .ldxr => base.with(cm.wr(xs(a.t))),',
     '        .ldar, .ldapr, .ldxr => base.with(cm.wr(xs(a.t))),'),
    ('        .dczva => cm.rd(xs(a.t)),',
     '        .dczva, .dcclean => cm.rd(xs(a.t)),'),
    ('        .ldar => {',
     '''        .dcclean => {
            cm.get(e, xs(a.t));
            e.set(cm.l_va);
            e.tlbCheck(at.k, at.pc, jc.tlb_r_off, 1);
            e.op(W.drop);
        },
        .ldar, .ldapr => {'''),
])

# 16. src/a64/jit/generic.zig: MSR NZCV/FPCR/FPSR, MRS CNTFRQ/CTR/TPIDRRO/CNTVCT, PAuth (NOP/XPAC/BR/LDRAA)
edit('src/a64/jit/generic.zig', [
    ('const opexec = @import("../opexec.zig");',
     'const opexec = @import("../opexec.zig");\nconst state = @import("../state.zig");\nconst kwemu = @import("../../emu/kwemu.zig");'),
    ('''    /// SVC (any immediate; it ends its block): leave with pc past it and
    /// jc.code_syscall, `run` raises KW_EV_SYSCALL
    svc,
};''',
     '''    /// SVC (any immediate; it ends its block): leave with pc past it and
    /// jc.code_syscall, `run` raises KW_EV_SYSCALL
    svc,
    /// MSR NZCV, Xt
    msr_nzcv,
    /// MSR FPCR / FPSR, Xt (h = 0 FPCR, 1 FPSR)
    msr_fp,
    /// MRS Xt, CNTVCT_EL0 (counter_base - l_jl - (b.ninsn - k))
    mrs_cntvct,
    /// PAC*/AUT* (keys disabled -> NOP; prologue guards pac_enabled & h == 0)
    pauth_nop,
    /// XPACI / XPACD / XPACLRI (q = is_data)
    xpac,
    /// RETAA/RETAB/BRAA*/BLRAA* (keys disabled -> plain indirect branch; h = key bit, q = blr)
    pauth_br,
    /// LDRAA/LDRAB (keys disabled -> plain 64-bit load; h = key bit, q = writeback, k = signed offset)
    ldraa,
};'''),
    ('''    // MRS Xt, <reg> (L = 1, op0 = 3, op1 = 3)
    switch (raw & 0xffff_ffe0) {
        0xd53b_4400 => return .{ .kind = .mrs_fp, .d = d, .h = 0 }, // FPCR
        0xd53b_4420 => return .{ .kind = .mrs_fp, .d = d, .h = 1 }, // FPSR
        0xd53b_4200 => return .{ .kind = .mrs_nzcv, .d = d },
        0xd53b_00e0 => return .{ .kind = .mrs_k, .d = d, .k = branch.dczid },
        else => {},
    }''',
     '''    // MRS / MSR Xt, <reg> (op0 = 3, op1 = 3)
    switch (raw & 0xffff_ffe0) {
        0xd53b_4400 => return .{ .kind = .mrs_fp, .d = d, .h = 0 }, // MRS FPCR
        0xd53b_4420 => return .{ .kind = .mrs_fp, .d = d, .h = 1 }, // MRS FPSR
        0xd53b_4200 => return .{ .kind = .mrs_nzcv, .d = d }, // MRS NZCV
        0xd53b_00e0 => return .{ .kind = .mrs_k, .d = d, .k = branch.dczid }, // MRS DCZID_EL0
        0xd53b_0020 => return .{ .kind = .mrs_k, .d = d, .k = branch.ctr }, // MRS CTR_EL0
        0xd53b_e000 => return .{ .kind = .mrs_k, .d = d, .k = branch.cntfrq }, // MRS CNTFRQ_EL0
        0xd53b_d060 => return .{ .kind = .mrs_k, .d = d, .k = 0 }, // MRS TPIDRRO_EL0
        0xd53b_e040 => return .{ .kind = .mrs_cntvct, .d = d }, // MRS CNTVCT_EL0
        0xd51b_4200 => return .{ .kind = .msr_nzcv, .n = d }, // MSR NZCV, Xt
        0xd51b_4400 => return .{ .kind = .msr_fp, .n = d, .h = 0 }, // MSR FPCR, Xt
        0xd51b_4420 => return .{ .kind = .msr_fp, .n = d, .h = 1 }, // MSR FPSR, Xt
        else => {},
    }
    // FEAT_PAuth: XPACLRI (hint), PAC*/AUT*/XPACI/XPACD, RETAA/RETAB/BRAA*/BLRAA*, LDRAA/LDRAB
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
    }'''),
    ('''pub fn usage(f: Fast) Use {''',
     '''pub fn enabled(e: *Emit, f: Fast) bool {
    return switch (f.kind) {
        .pauth_nop, .xpac, .pauth_br, .ldraa => c.implemented & c.featureBit(.paca) != 0 and e.cpu().priv.a64.isa & c.featureBit(.paca) != 0,
        else => true,
    };
}

pub fn usage(f: Fast) Use {'''),
    ('''        .svc => .{},
    };
}''',
     '''        .svc => .{},
        .msr_nzcv => cm.rd(xs(f.n)).with(.{ .flags_write = true }),
        .msr_fp => cm.rd(xs(f.n)),
        .mrs_cntvct => cm.wr(xs(f.d)),
        .pauth_nop => .{ .pauth_mask = f.h },
        .xpac => cm.rd(xs(f.d)).with(cm.wr(xs(f.d))),
        .pauth_br => cm.rd(xs(f.n)).with(if (f.q) cm.wr(30) else Use{}).with(.{ .pauth_mask = f.h }),
        .ldraa => cm.rd(f.n).with(cm.wr(xs(f.d))).with(if (f.q) cm.wr(f.n) else Use{}).with(.{ .pauth_mask = f.h }),
    };
}'''),
    ('''        .mrs_k => {
            e.k64(f.k);
            cm.set(e, xs(f.d));
        },''',
     '''        .mrs_k => {
            e.k64(f.k);
            cm.set(e, xs(f.d));
        },
        .msr_nzcv => {
            cm.get(e, xs(f.n));
            e.k64(0xf000_0000);
            e.op(W.i64_and);
            e.set(cm.l_nzcv);
            alu.exactNow(e);
        },
        .msr_fp => {
            e.get(jc.l_x);
            e.addr();
            cm.get(e, xs(f.n));
            e.k64(if (f.h == 0) c.FPCR_MASK else c.FPSR_MASK);
            e.op(W.i64_and);
            e.mem(W.i64_store32, 2, fpcr_off + 4 * @as(u64, f.h));
        },
        .mrs_cntvct => {
            const cbase_off = jc.priv_off + @offsetOf(@FieldType(kwemu.Cpu, "priv"), "a64") + @offsetOf(state.Priv, "counter_base");
            e.get(jc.l_cpu);
            e.addr();
            e.mem(W.i64_load, 3, cbase_off);
            e.get(jc.l_jl);
            e.op(W.i64_sub);
            e.k64(@as(u64, at.b.ninsn) - @as(u64, at.k));
            e.op(W.i64_sub);
            cm.set(e, xs(f.d));
        },
        .pauth_nop => {},
        .xpac => {
            // Strip PAC bits: sign-extend bit 55 into 54..48 (data, preserving TBI)
            // or 63..48 (insn).
            cm.get(e, xs(f.d));
            e.tee(cm.l_t);
            e.k64(if (f.q) @as(u64, 0x00ff_0000_0000_0000) else @as(u64, 0xffff_0000_0000_0000));
            e.op(W.i64_or);
            e.get(cm.l_t);
            e.k64(if (f.q) @as(u64, 0xff00_ffff_ffff_ffff) else @as(u64, 0x0000_ffff_ffff_ffff));
            e.op(W.i64_and);
            e.get(cm.l_t);
            e.k64(55);
            e.op(W.i64_shr_u);
            e.k64(1);
            e.op(W.i64_and);
            e.op(W.i32_wrap);
            e.op(W.select);
            cm.set(e, xs(f.d));
        },
        .pauth_br => {
            // Note: tier.zig appends a synthetic .goto after every .generic terminator,
            // so we must branch out (or dispatch to a region member) directly here rather
            // than falling through into that .goto.
            jit.sync(e);
            cm.get(e, xs(f.n));
            e.set(cm.l_npc);
            if (f.q) {
                e.k64(at.pc +% 4);
                cm.set(e, 30);
            }
            e.k64(jc.code_done);
            e.set(cm.l_code);
            if (e.rg) |rg| {
                for (0..rg.n) |t| e.targetIf(rg, t);
                e.statInc(jc.Jx.region_out);
            }
            e.brExit();
        },
        .ldraa => {
            cm.get(e, f.n);
            if (f.k != 0) {
                e.k64(f.k);
                e.op(W.i64_add);
            }
            e.set(cm.l_va);
            e.tlbCheck(at.k, at.pc, jc.tlb_r_off, 8);
            e.mem(W.i64_load, 3, 0);
            if (f.q and f.n != xs(f.d)) {
                e.set(cm.l_t);
                e.get(cm.l_va);
                cm.set(e, f.n);
                e.get(cm.l_t);
            }
            cm.set(e, xs(f.d));
        },'''),
])

# 16b. src/a64/jit/branch.zig: let indirect recognize .pauth_br
edit('src/a64/jit/branch.zig', [
    ('const alu = @import("alu.zig");',
     'const alu = @import("alu.zig");\nconst gen = @import("generic.zig");'),
    ('''pub fn indirect(last: Op) bool {
    return last.h == .br or last.h == .blr;
}''',
     '''pub fn indirect(last: Op) bool {
    if (last.h == .br or last.h == .blr) return true;
    if (last.h == .generic) if (gen.decode(last.aux())) |f| return f.kind == .pauth_br;
    return false;
}'''),
])

# 17. src/a64/jit/emit.zig: pauth_mask in Use, gen.enabled(), single prologue PAuth guard
edit('src/a64/jit/emit.zig', [
    ('''    flags_read: bool = false,
    flags_write: bool = false,

    pub fn add(u: *Use, x: Use) void {
        u.read |= x.read;
        u.write |= x.write;
        u.vread |= x.vread;
        u.vwrite |= x.vwrite;
        u.tpidr_read = u.tpidr_read or x.tpidr_read;
        u.tpidr_write = u.tpidr_write or x.tpidr_write;
        u.flags_read = u.flags_read or x.flags_read;
        u.flags_write = u.flags_write or x.flags_write;
    }''',
     '''    flags_read: bool = false,
    flags_write: bool = false,
    /// Bits 0..3 (IA/IB/DA/DB): PAuth keys whose disabled fast path this module assumes.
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
    }'''),
    ('''    const fast = if (family(o.h) == .none) gen.decode(o.aux()) else null;
    const aa: ?atomic.A = if (family(o.h) == .none and fast == null) atomic.decode(o.aux()) else null;''',
     '''    const fast_raw = if (family(o.h) == .none) gen.decode(o.aux()) else null;
    const fast = if (fast_raw) |f| (if (gen.enabled(e, f)) f else null) else null;
    const aa: ?atomic.A = if (family(o.h) == .none and fast == null) atomic.decode(o.aux()) else null;'''),
    ('''pub fn prologue(e: *Emit, use: Use) void {''',
     '''/// Single prologue guard emitted before register loads when a module assumes
/// disabled PAuth keys: if any used key is enabled, hand back at op 0 cleanly.
pub fn preGuard(e: *Emit, use: Use) void {
    if (use.pauth_mask == 0) return;
    const pac_off = a64_off + @offsetOf(state.Priv, "pac_enabled");
    e.get(jc.l_cpu);
    e.addr();
    e.mem(W.i32_load, 2, pac_off);
    e.k32(use.pauth_mask);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(jc.l_jl);
    e.k64(8);
    e.op(W.i64_shl);
    e.op(W.@"return");
    e.close();
}

pub fn prologue(e: *Emit, use: Use) void {'''),
])

# 18. src/emu/jitcore.zig:
# - kw-near warm neighbor packing
# - Emit.preGuard (in emitModule and emitRegionV2)
# - fast chainOut (omit grow checks when statically closed, guard ref_bit store, single ninsn load)
# - pc-first lookupFast (avoid tgen/tlb_x loads on pc mismatch, break straight to leave on stale tgen)
edit('src/emu/jitcore.zig', [
    ('            /// cap_chain usable (State.chain): `chainOut` at every exit.\n            chain: bool = false,',
     '            /// cap_chain usable (State.chain): `chainOut` at every exit.\n            chain: bool = false,\n            /// Region is statically closed (full, self-loop, or shortened): skip grow checks in chainOut.\n            closed: bool = false,'),
    # fast chainOut
    ('''                // Growth along exits (`noteExit`), counted here: an exit from
                // an open region (pool entry cur_slot) towards a block of
                // another module counts towards that block's `hits`; the
                // exit that would reach the region's threshold goes to `run`,
                // whose noteExit counts it and grows the region.
                const own = l_next;
                const h = l_cur;
                const hits_off = blocks_off + @offsetOf(Block, "jx") + @offsetOf(BlockState, "hits");
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "cur_slot"));
                e.set(own);
                e.get(lt);
                e.k64(slot_mask);
                e.op(W.i64_and);
                e.get(own);
                e.op(W.i64_ne);
                e.open(W.@"if", W.void_t);
                e.get(l_cpu);
                e.get(own);
                e.k64(3);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.addr();
                e.mem(W.i64_load, 3, jit_off + @offsetOf(State, "page"));
                e.k64(page_closed);
                e.op(W.i64_and);
                e.op(W.i64_eqz);
                e.open(W.@"if", W.void_t);
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load32_u, 2, hits_off);
                e.k64(1);
                e.op(W.i64_add);
                e.set(h);
                e.get(h);
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "grow_threshold"));
                // max(1, size >> 10)
                e.get(l_cpu);
                e.get(own);
                e.k64(1);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.addr();
                e.mem(W.i64_load16_u, 1, jit_off + @offsetOf(State, "size"));
                e.k64(10);
                e.op(W.i64_shr_u);
                e.set(I.l_va);
                e.k64(1);
                e.get(I.l_va);
                e.get(I.l_va);
                e.op(W.i64_eqz);
                e.op(W.select); // size >> 10 == 0 ? 1 : size >> 10
                e.op(W.i64_mul);
                if (chain_grow_shift != 0) {
                    e.k64(chain_grow_shift);
                    e.op(W.i64_shl);
                }
                e.op(W.i64_ge_u);
                e.op(W.br_if);
                e.uleb(2); // leave
                e.get(I.l_e);
                e.addr();
                e.get(h);
                e.mem(W.i64_store32, 2, hits_off);
                e.close();
                e.close();
                // the budget covers it, nothing stops it
                e.get(l_jl);
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load16_u, 1, blocks_off + @offsetOf(Block, "ninsn"));
                e.op(W.i64_lt_u);
                e.op(W.br_if);
                e.uleb(0);
                I.poll(e);
                e.op(W.br_if);
                e.uleb(0);
                // charge, referenced, cur
                e.get(l_jl);
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load16_u, 1, blocks_off + @offsetOf(Block, "ninsn"));
                e.op(W.i64_sub);
                e.set(l_jl);
                e.get(I.l_e);
                e.addr();
                e.get(lt);
                e.k64(ref_bit);
                e.op(W.i64_or);
                e.mem(W.i64_store32, 2, blocks_off + jst_off);''',
     '''                const own = l_next;
                const h = l_cur;
                if (!e.closed) {
                    // Growth along exits (`noteExit`) for open regions only.
                    const hits_off = blocks_off + @offsetOf(Block, "jx") + @offsetOf(BlockState, "hits");
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "cur_slot"));
                    e.set(own);
                    e.get(lt);
                    e.k64(slot_mask);
                    e.op(W.i64_and);
                    e.get(own);
                    e.op(W.i64_ne);
                    e.open(W.@"if", W.void_t);
                    e.get(l_cpu);
                    e.get(own);
                    e.k64(3);
                    e.op(W.i64_shl);
                    e.op(W.i64_add);
                    e.addr();
                    e.mem(W.i64_load, 3, jit_off + @offsetOf(State, "page"));
                    e.k64(page_closed);
                    e.op(W.i64_and);
                    e.op(W.i64_eqz);
                    e.open(W.@"if", W.void_t);
                    e.get(I.l_e);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, hits_off);
                    e.k64(1);
                    e.op(W.i64_add);
                    e.set(h);
                    e.get(h);
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "grow_threshold"));
                    // max(1, size >> 10)
                    e.get(l_cpu);
                    e.get(own);
                    e.k64(1);
                    e.op(W.i64_shl);
                    e.op(W.i64_add);
                    e.addr();
                    e.mem(W.i64_load16_u, 1, jit_off + @offsetOf(State, "size"));
                    e.k64(10);
                    e.op(W.i64_shr_u);
                    e.set(I.l_va);
                    e.k64(1);
                    e.get(I.l_va);
                    e.get(I.l_va);
                    e.op(W.i64_eqz);
                    e.op(W.select); // size >> 10 == 0 ? 1 : size >> 10
                    e.op(W.i64_mul);
                    if (chain_grow_shift != 0) {
                        e.k64(chain_grow_shift);
                        e.op(W.i64_shl);
                    }
                    e.op(W.i64_ge_u);
                    e.op(W.br_if);
                    e.uleb(2); // leave
                    e.get(I.l_e);
                    e.addr();
                    e.get(h);
                    e.mem(W.i64_store32, 2, hits_off);
                    e.close();
                    e.close();
                }
                // the budget covers it, nothing stops it (single ninsn load into h)
                e.get(l_jl);
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load16_u, 1, blocks_off + @offsetOf(Block, "ninsn"));
                e.tee(h);
                e.op(W.i64_lt_u);
                e.op(W.br_if);
                e.uleb(0);
                I.poll(e);
                e.op(W.br_if);
                e.uleb(0);
                // charge, referenced (only write if ref_bit clear), cur
                e.get(l_jl);
                e.get(h);
                e.op(W.i64_sub);
                e.set(l_jl);
                e.get(lt);
                e.k64(ref_bit);
                e.op(W.i64_and);
                e.op(W.i64_eqz);
                e.open(W.@"if", W.void_t);
                e.get(I.l_e);
                e.addr();
                e.get(lt);
                e.k64(ref_bit);
                e.op(W.i64_or);
                e.mem(W.i64_store32, 2, blocks_off + jst_off);
                e.close();'''),
    # pc-first lookupFast: check pc before touching tgen/tlb_x; on pc match with stale tgen, leave immediately
    ('''                for (0..2) |way| {
                    if (way == 1) {
                        e.get(I.l_e);
                        e.k64(bs);
                        e.op(W.i64_add);
                        e.set(I.l_e);
                    }
                    e.get(I.l_e);
                    e.addr();
                    e.mem(W.i64_load, 3, blocks_off + @offsetOf(Block, "pc"));
                    e.get(I.l_npc);
                    e.op(W.i64_eq);
                    e.get(I.l_e);
                    e.addr();
                    e.mem(W.i64_load, 3, blocks_off + @offsetOf(Block, "tgen"));
                    e.tee(lt);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load, 3, gen_off);
                    e.op(W.i64_eq);
                    e.get(lt);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load, 3, gen_off + @sizeOf(XTlb));
                    e.op(W.i64_eq);
                    e.op(W.i32_or);
                    e.op(W.i32_and);
                    e.op(W.br_if);
                    e.uleb(0); // hit
                }''',
     '''                for (0..2) |way| {
                    if (way == 1) {
                        e.get(I.l_e);
                        e.k64(bs);
                        e.op(W.i64_add);
                        e.set(I.l_e);
                    }
                    e.get(I.l_e);
                    e.addr();
                    e.mem(W.i64_load, 3, blocks_off + @offsetOf(Block, "pc"));
                    e.get(I.l_npc);
                    e.op(W.i64_eq);
                    e.open(W.@"if", W.void_t);
                    e.get(I.l_e);
                    e.addr();
                    e.mem(W.i64_load, 3, blocks_off + @offsetOf(Block, "tgen"));
                    e.tee(lt);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load, 3, gen_off);
                    e.op(W.i64_eq);
                    e.get(lt);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load, 3, gen_off + @sizeOf(XTlb));
                    e.op(W.i64_eq);
                    e.op(W.i32_or);
                    e.op(W.br_if);
                    e.uleb(1); // hit (breaks out of if + hit block)
                    e.op(W.br);
                    e.uleb(2); // stale copy of this pc: leave (no duplicate pc in other way)
                    e.close();
                }'''),
    # Pass closed into emitModule
    ('''            const len = while (true) {
                if (emitModule(cpu, b, if (rg.n > 1) rg else null, &limit)) |n| break n else |e| switch (e) {''',
     '''            const len = while (true) {
                const is_closed = closed or (rg.n == 1 and selfLoop(cpu, b)) or rg.n >= @min(st.region_max, max_members);
                if (emitModuleEx(cpu, b, if (rg.n > 1) rg else null, &limit, is_closed)) |n| break n else |e| switch (e) {'''),
    ('''        pub fn emitModule(cpu: *Cpu, b: *const Block, rg: ?*Region, limit: *usize) Error!usize {
            const all = I.ops(cpu, b);''',
     '''        pub fn emitModule(cpu: *Cpu, b: *const Block, rg: ?*Region, limit: *usize) Error!usize {
            return emitModuleEx(cpu, b, rg, limit, false);
        }
        pub fn emitModuleEx(cpu: *Cpu, b: *const Block, rg: ?*Region, limit: *usize, closed: bool) Error!usize {
            const all = I.ops(cpu, b);'''),
    ('''            if (rg) |r| if (cpu.priv.jit.caps & cap_v2 != 0) {
                if (try emitRegionV2(cpu, r)) |len| return len;
            };
            const full = u == all.len;
            const self_loop = rg == null and full and I.selfLoop(all[all.len - 1], b);

            var e = Emit.init(&cpu.priv.jit, rg);''',
     '''            if (rg) |r| if (cpu.priv.jit.caps & cap_v2 != 0) {
                if (try emitRegionV2(cpu, r, closed)) |len| return len;
            };
            const full = u == all.len;
            const self_loop = rg == null and full and I.selfLoop(all[all.len - 1], b);

            var e = Emit.init(&cpu.priv.jit, rg);
            e.closed = closed;'''),
    ('''            e.use = &use;
            I.prologue(&e, use);''',
     '''            e.use = &use;
            if (@hasDecl(I, "preGuard")) I.preGuard(&e, use);
            I.prologue(&e, use);'''),
    ('''        fn emitRegionV2(cpu: *Cpu, rg: *Region) Error!?usize {''',
     '''        fn emitRegionV2(cpu: *Cpu, rg: *Region, closed: bool) Error!?usize {'''),
    ('''            var e = Emit.init(&cpu.priv.jit, rg);
            e.v2 = true;''',
     '''            var e = Emit.init(&cpu.priv.jit, rg);
            e.closed = closed;
            e.v2 = true;'''),
    ('''                if (!e.tail) {
                    e.k32(0);
                    e.gset();
                }
                for (0..n) |_| e.open(W.block, W.void_t);''',
     '''                if (!e.tail) {
                    e.k32(0);
                    e.gset();
                }
                if (@hasDecl(I, "preGuard")) {
                    var all_use: Use = .{};
                    for (0..n) |m| {
                        const all_ops = I.ops(cpu, rg.block(m));
                        var uu: usize = 0;
                        while (uu < all_ops.len and I.supported(all_ops[uu])) uu += 1;
                        all_use.add(I.blockUse(all_ops[0..uu]));
                    }
                    I.preGuard(&e, all_use);
                }
                for (0..n) |_| e.open(W.block, W.void_t);'''),
    # kw-near: spare-slot warm same-page neighbor packing
    ('        /// Collect the region for b (see above).',
     '''        const Neighbors = struct {
            const Entry = struct { idx: u32, heat: u32 };
            entries: [4]Entry = undefined,
            len: usize = 0,

            fn offer(list: *Neighbors, idx: u32, heat: u32) void {
                var j: usize = 0;
                while (j < list.len and list.entries[j].heat >= heat) j += 1;
                if (j == list.entries.len) return;
                list.len = @min(list.len + 1, list.entries.len);
                var k = list.len - 1;
                while (k > j) : (k -= 1) list.entries[k] = list.entries[k - 1];
                list.entries[j] = .{ .idx = idx, .heat = heat };
            }

            fn fill(list: *const Neighbors, rg: *Region, limit: usize) void {
                var left: u32 = 64;
                for (list.entries[0..list.len]) |entry| {
                    if (rg.n >= limit) return;
                    const count = rg.cpu.priv.blocks[entry.idx].ninsn;
                    if (count > left) continue;
                    const before = rg.n;
                    addMember(rg, entry.idx);
                    if (rg.n != before) left -= count;
                }
            }
        };

        /// Collect the region for b (see above).'''),
    ('            pageWarm(cpu, b, rg, limit);',
     '            var extra: Neighbors = .{};\n            pageWarm(cpu, b, rg, limit, &extra);'),
    ('''            }
        }

        /// Add the blocks of b's page''',
     '''            }
            extra.fill(rg, limit);
        }

        /// Add the blocks of b's page'''),
    ('fn pageWarm(cpu: *Cpu, b: *const Block, rg: *Region, limit: usize) void {',
     'fn pageWarm(cpu: *Cpu, b: *const Block, rg: *Region, limit: usize, extra: *Neighbors) void {'),
    ('                if (heatOf(cpu, &cpu.priv.blocks[i]) >= min) addMember(rg, i);',
     '''                const heat = heatOf(cpu, &cpu.priv.blocks[i]);
                if (heat >= min) {
                    addMember(rg, i);
                } else if (cpu.priv.jit.threshold >= 65536 and heat >= (min >> 4) and cpu.priv.blocks[i].ninsn <= 32) {
                    extra.offer(i, heat);
                }'''),
])

# 19. Update the two other existing unimplemented-encoding tests (now gated on feature bits)
edit('src/a64/tests_excl.zig', [
    ('        0xd65f0bff, 0xd71f0820, 0xd63f081f, // retaa, braa, blraaz\n', ''),
])
edit('src/a64/tests_lse.zig', [
    ('        ldop(3, 1, 0, .add, 31, 3, 2) | (1 << 15) | (4 << 12), // LDAPR (FEAT_LRCPC)\n', ''),
])

# 20. Append kw-v3-isa unit tests + kw-near + kw-remap tests
with (target / 'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n' + Path('kw-near-test.zig').read_text())
    f.write('\n' + Path('kw-v3-isa-test.zig').read_text())
with (target / 'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n' + Path('kw-remap-test.zig').read_text())
