# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v31 clean-room engine/JIT optimizations.

Apply after kw-v30-objc-preopt.py and BEFORE kw-v26-emitter.py.

Switches (both default 1):
  KW_V31_PAC_FOLD=1       Fold Carryseed arm64e PAC-NOP check sequences
                          (mov xB, xA; nop; cmp xA, xB; b.eq +8; brk #imm16)
                          into 4 in-block ops with constant-equal lazy flags
                          (zero ALU, no block split, exact retirement count 4).
  KW_V31_RET_DEAD_NZCV=1  Elide NZCV materialisation/commit on shared-cache
                          [0x180000000, 0x300000000) normal RET/RETAA/RETAB
                          exits ONLY when flags are behind a conditional branch
                          or from a folded PAC-NOP check (never straight-line
                          outlined `cmp; ret`). Drop `flags_write` (and
                          `flags_read` if no live-in read) when no path in the
                          module/cluster commits `l_nzcv`.

Both 0: exits immediately without modifying any file (byte-for-byte identical
to v30).
"""
import os
from pathlib import Path
import sys


def flag(name):
    key = 'KW_V31_' + name
    value = os.environ.get(key, '1')
    if value not in ('0', '1'):
        raise ValueError(f'{key} must be 0 or 1')
    return value == '1'


pac_fold, ret_dead_nzcv = map(flag, ('PAC_FOLD', 'RET_DEAD_NZCV'))
if not (pac_fold or ret_dead_nzcv):
    sys.exit(0)

tree = Path(sys.argv[1]).resolve()
if (tree / 'src/jit-emitter.zig').exists():
    raise ValueError('Run kw-v31-opt.py before kw-v26-emitter.py')

a64 = tree / 'src/a64'
jit = a64 / 'jit'
jc = tree / 'src/emu/jitcore.zig'
tier = a64 / 'tier.zig'
opexec = a64 / 'opexec.zig'
alu = jit / 'alu.zig'
branch = jit / 'branch.zig'
emit = jit / 'emit.zig'
generic = jit / 'generic.zig'
files = {}


def read(path):
    if path not in files:
        files[path] = path.read_text()
    return files[path]


def edit(path, old, new, count=1):
    source = read(path)
    if source.count(old) != count:
        raise ValueError(f'{path}: expected {count}, got {source.count(old)} for {old!r}')
    files[path] = source.replace(old, new)


def before(path, anchor, code):
    edit(path, anchor, code + anchor)


files[a64 / 'kwv31.zig'] = '''// SPDX-License-Identifier: GPL-2.0-only
//! Tabphone v31 clean-room optimizations:
//!  1. Dead arm64e PAC-NOP check folding (`pac_fold`).
//!  2. Behind-a-branch dead-NZCV elision on shared-cache RET exits (`ret_dead_nzcv`).

pub const pac_fold = PAC_FOLD;
pub const ret_dead_nzcv = RET_DEAD_NZCV;

/// Exact NZCV produced by `cmp xA, xB` when xA == xB (Z=1, C=1, N=0, V=0).
pub const eq_nzcv: u32 = 0x6000_0000;

/// Sentinel in `Op.d` of `H.nop` marking a folded PAC-NOP compare (`NZCV = eq_nzcv`).
/// PAuth hints use bits 0..3 only (IA/IB/DA/DB), so 0x80 is strictly disjoint.
pub const nop_const_eq: u8 = 0x80;

/// Apple iOS 26 dyld shared cache virtual address range [0x180000000, 0x300000000).
/// Synthetic QEMU tests, Linux kernel code, and non-cache binaries sit outside this range.
pub const sc_start: u64 = 0x1_8000_0000;
pub const sc_end: u64 = 0x3_0000_0000;

pub inline fn inSharedCache(pc: u64) bool {
    return pc >= sc_start and pc < sc_end;
}

/// Decoded registers of the 5-instruction arm64e PAC-NOP check sequence left
/// when Carryseed's fwprep replaces `aut*`/`xpac*` with `nop`:
///   w0: mov  xB, xA       (0xaa0003e0 | A<<16 | B; A != 31, B != 31, A != B)
///   w1: nop               (0xd503201f)
///   w2: cmp  xA, xB       (0xeb00001f | Rm<<16 | Rn<<5; {Rn,Rm} == {A,B})
///   w3: b.eq +8           (0x54000040)
///   w4: brk  #imm16       ((w4 & 0xffe0001f) == 0xd4200000)
pub const PacCheck = struct {
    a: u8,
    b: u8,
};

pub inline fn matchPacCheck(w0: u32, w1: u32, w2: u32, w3: u32, w4: u32) ?PacCheck {
    if ((w0 & 0xffe0_ffe0) != 0xaa00_03e0) return null;
    if (w1 != 0xd503_201f) return null;
    if ((w2 & 0xffe0_fc1f) != 0xeb00_001f) return null;
    if (w3 != 0x5400_0040) return null;
    if ((w4 & 0xffe0_001f) != 0xd420_0000) return null;
    const a: u8 = @intCast((w0 >> 16) & 31);
    const b: u8 = @intCast(w0 & 31);
    if (a == 31 or b == 31 or a == b) return null;
    const rn: u8 = @intCast((w2 >> 5) & 31);
    const rm: u8 = @intCast((w2 >> 16) & 31);
    if ((rn == a and rm == b) or (rn == b and rm == a)) {
        return .{ .a = a, .b = b };
    }
    return null;
}
'''.replace('PAC_FOLD', str(pac_fold).lower()).replace('RET_DEAD_NZCV', str(ret_dead_nzcv).lower())

# ---- 1. Dead arm64e PAC-NOP check folding (tier.zig + opexec.zig) -------------
if pac_fold:
    before(tier, 'pub const objc = @import("objc.zig");', 'pub const kwv31 = @import("kwv31.zig");\n')
    edit(tier, '''fn isLeaf(start: u64, max: usize) bool {
    var at = start;
    for (0..max) |_| {
        const w = Cpu.hostRead(u32, at);''', '''fn isLeaf(start: u64, max: usize) bool {
    var at = start;
    var i: usize = 0;
    while (i < max) : (i += 1) {
        const w = Cpu.hostRead(u32, at);
        if (kwv31.pac_fold and (w & 0xffe0_ffe0) == 0xaa00_03e0 and i + 4 <= max and (at & page_mask) + 20 <= 4096) {
            const w1 = Cpu.hostRead(u32, at + 4);
            const w2 = Cpu.hostRead(u32, at + 8);
            const w3 = Cpu.hostRead(u32, at + 12);
            const w4 = Cpu.hostRead(u32, at + 16);
            if (kwv31.matchPacCheck(w, w1, w2, w3, w4)) |pac| {
                if (pac.b == 30) return false;
                at +%= 20;
                if (at & page_mask == 0) return false;
                i += 3;
                continue;
            }
        }''')
    edit(tier, '''        while (n < max_block) {
            const inst = Cpu.hostRead(u32, page + (cur & page_mask));''', '''        while (n < max_block) {
            const inst = Cpu.hostRead(u32, page + (cur & page_mask));
            if (kwv31.pac_fold and (inst & 0xffe0_ffe0) == 0xaa00_03e0 and n + 4 <= max_block and (cur & page_mask) + 20 <= 4096 and cur +% 20 != pc) {
                const off = cur & page_mask;
                const w1 = Cpu.hostRead(u32, page + off + 4);
                const w2 = Cpu.hostRead(u32, page + off + 8);
                const w3 = Cpu.hostRead(u32, page + off + 12);
                const w4 = Cpu.hostRead(u32, page + off + 16);
                if (kwv31.matchPacCheck(inst, w1, w2, w3, w4)) |pac| {
                    raw[n] = inst;
                    raw[n + 1] = w1;
                    raw[n + 2] = w2;
                    raw[n + 3] = w3;
                    chunks.* |= kwemu.chunkMask(off, 16);
                    if (lr != 0 and pac.b == 30) lr = 0;
                    const target = cur +% 20;
                    @as(*[2]u64, @ptrCast(&o[n])).* = .{ ops.opLo(.mov, pac.b, pac.a, 0, 0, 0, 0, 0), std.math.maxInt(u64) };
                    @as(*[2]u64, @ptrCast(&o[n + 1])).* = .{ @intFromEnum(ops.H.nop), 0 };
                    @as(*[2]u64, @ptrCast(&o[n + 2])).* = .{ ops.opLo(.nop, 0, 0, 0, kwv31.nop_const_eq, 0, 0, 0), 0 };
                    @as(*[2]u64, @ptrCast(&o[n + 3])).* = .{ @intFromEnum(ops.H.b_f), target };
                    n += 4;
                    cur = target;
                    linear = false;
                    end = false;
                    if (cur & page_mask == 0 or cur & ~page_mask != vpage) break;
                    continue;
                }
            }''')

    before(opexec, 'const objc = @import("objc.zig");', 'const kwv31 = @import("kwv31.zig");\n')
    edit(opexec, '''        .nop => {
            const pm: u32 = @truncate(fld(w, 4));
            if (pm != 0 and (cpu.priv.a64.pac_enabled & pm) != 0)
                @call(.never_inline, execPacHint, .{ cpu, x, @as(u32, @truncate(imm)) });
            return .cont;
        },''', '''        .nop => {
            const pm: u32 = @truncate(fld(w, 4));
            if (pm != 0) {
                if (kwv31.pac_fold and pm == kwv31.nop_const_eq) {
                    nzcvPtr(x).* = kwv31.eq_nzcv;
                } else if ((cpu.priv.a64.pac_enabled & pm) != 0) {
                    @call(.never_inline, execPacHint, .{ cpu, x, @as(u32, @truncate(imm)) });
                }
            }
            return .cont;
        },''')

# ---- 2. JIT: .const_eq lazy flags & behind-branch shared-cache RET elision ----
before(alu, 'const crc = @import("crc.zig");', 'const kwv31 = @import("../kwv31.zig");\n')
before(emit, 'pub const objc = @import("objc.zig");', 'const kwv31 = @import("../kwv31.zig");\n')

if pac_fold:
    edit(alu, '''    /// N and Z of R, C = V = 0 (ANDS, BICS, TST).
    logic,
};''', '''    /// N and Z of R, C = V = 0 (ANDS, BICS, TST).
    logic,
    /// Constant NZCV = 0x6000_0000 (Z=1, C=1, N=0, V=0) from a folded PAC-NOP check.
    const_eq,
};''')
    edit(alu, '''        .nop => blk: {
            if (o.d == 0) break :blk .{};''', '''        .nop => blk: {
            if (o.d == 0) break :blk .{};
            if (kwv31.pac_fold and o.d == kwv31.nop_const_eq) break :blk flags;''')
    edit(alu, '''        .alu => switch (o.h) {
            .adds_i, .ands_i, .addsubs_r, .adds_rr, .ands_r => .write,''', '''        .alu => switch (o.h) {
            .nop => if (kwv31.pac_fold and o.d == kwv31.nop_const_eq) .write else .none,
            .adds_i, .ands_i, .addsubs_r, .adds_rr, .ands_r => .write,''')
    edit(alu, '''            else => unreachable,
        },
    }
}

/// Push (mask >> (NZCV >> 28)) & 1''', '''            else => unreachable,
        },
        .const_eq => unreachable,
    }
}

/// Push (mask >> (NZCV >> 28)) & 1''')
    edit(alu, '''pub fn cond(e: *Emit, mask: u16) void {
    const x = &e.x.alu;
    if (mask == 0xffff) return e.k32(1);''', '''pub fn cond(e: *Emit, mask: u16) void {
    const x = &e.x.alu;
    if (mask == 0xffff) return e.k32(1);
    if (kwv31.pac_fold and x.kind == .const_eq) return e.k32(@intCast((mask >> 6) & 1));''')
    edit(alu, '''fn materialise(e: *Emit) void {
    const x = &e.x.alu;
    if (x.kind == .exact) return e.get(cm.l_nzcv);''', '''fn materialise(e: *Emit) void {
    const x = &e.x.alu;
    if (x.kind == .exact) return e.get(cm.l_nzcv);
    if (kwv31.pac_fold and x.kind == .const_eq) {
        e.statInc(jc.Jx.sync_site + e.site);
        e.site = 0;
        e.k64(kwv31.eq_nzcv);
        return;
    }''')
    edit(alu, '''        .nop => {
            if (o.d != 0 and e.table and (e.cpu().priv.a64.isa & common.featureBit(.paca) != 0)) {''', '''        .nop => {
            if (kwv31.pac_fold and o.d == kwv31.nop_const_eq) {
                if (!isDead(e, at)) {
                    e.x.alu.fr_deferred = false;
                    produced(e, at, .const_eq, null, false, 0);
                }
                return;
            }
            if (o.d != 0 and e.table and (e.cpu().priv.a64.isa & common.featureBit(.paca) != 0)) {''')
    edit(emit, '''        .alu => switch (o.h) {
            .adds_i, .ands_i, .addsubs_r, .adds_rr, .ands_r, .ccmp => false,''', '''        .alu => switch (o.h) {
            .nop => !kwv31.pac_fold or o.d != kwv31.nop_const_eq,
            .adds_i, .ands_i, .addsubs_r, .adds_rr, .ands_r, .ccmp => false,''')

if ret_dead_nzcv:
    before(alu, '    /// Straight-line known GPR constants (bits 0..30 = X0..X30; never SP/XZR).', '''    /// Current lazy flag state was already consumed by a conditional branch (bcond_x).
    consumed_by_branch: bool = false,
    /// Last flag producer reaches a shared-cache RET eligible for dead-NZCV elision.
    ret_elide_last: bool = false,
''')
    before(alu, 'pub fn beginMember(e: *Emit, o: []const Op) void {', '''inline fn isConstEq(o: Op) bool {
    return kwv31.pac_fold and o.h == .nop and o.d == kwv31.nop_const_eq;
}

fn isPauthRet(e: *Emit, o: Op) bool {
    if (o.h != .generic) return false;
    const raw = o.aux();
    if (raw != 0xd65f_0bff and raw != 0xd65f_0fff) return false;
    const f = gen.decode(raw) orelse return false;
    return f.kind == .pauth_br and gen.enabled(e, f);
}

/// Index of a normal RET / RETAA / RETAB terminator in `o`, or null.
pub fn retIndex(e: *Emit, o: []const Op) ?usize {
    if (o.len == 0) return null;
    const last = o[o.len - 1];
    if (last.h == .br and last.b == 30 and last.c == 0) return o.len - 1;
    if (last.h == .generic and isPauthRet(e, last)) return o.len - 1;
    if (last.h == .goto and o.len >= 2 and o[o.len - 2].h == .generic and isPauthRet(e, o[o.len - 2]))
        return o.len - 2;
    return null;
}

fn exactFlagOp(e: *Emit, o: Op) bool {
    if (o.h == .adc and o.g & 2 != 0) return true;
    if (jit.family(o.h) != .none) return false;
    const raw = o.aux();
    if (gen.decode(raw)) |f| {
        if (gen.enabled(e, f)) {
            return switch (f.kind) {
                .msr_nzcv, .fcmp, .fccmp, .fjcvtzs => true,
                else => false,
            };
        }
        return true;
    }
    if (@import("atomic.zig").decode(raw)) |a| return !@import("atomic.zig").enabled(e, a);
    if (ops.xzrLoad(@truncate(raw), o.imm)) |l| return !jit.mem.supported(l);
    if (vec.decode(raw)) |vv| return !vec.enabled(e, vv);
    if (crc.decode(raw)) |cc| return !crc.enabled(e, cc);
    return true;
}

pub const MemberFlags = struct {
    reads_live_in: bool = false,
    needs_commit: bool = false,
};

const OpClass = enum {
    pure_no_flags,
    pure_reads_flags,
    lazy_write,
    lazy_ccmp,
    direct_nzcv,
    direct_nzcv_reads,
    may_exit,
    fallback_generic,
};

fn classifyOp(e: *Emit, o: Op) OpClass {
    return switch (jit.family(o.h)) {
        .bits => .pure_no_flags,
        .alu => switch (o.h) {
            .nop => if (isConstEq(o)) .lazy_write else .pure_no_flags,
            .adds_i, .ands_i, .addsubs_r, .adds_rr, .ands_r => .lazy_write,
            .ccmp => .lazy_ccmp,
            .csel => .pure_reads_flags,
            .adc => if (o.g & 2 != 0) .direct_nzcv_reads else .pure_reads_flags,
            else => .pure_no_flags,
        },
        .branch => if (o.h == .b_f or o.h == .bl_f or (o.h == .b_far and o.b == 0)) .pure_no_flags else .may_exit,
        .mem => .may_exit,
        .none => blk: {
            const raw = o.aux();
            if (gen.decode(raw)) |f| {
                if (gen.enabled(e, f)) {
                    break :blk switch (f.kind) {
                        .to_x, .from_x, .ins64, .movi, .logic, .dup,
                        .mrs_fp, .mrs_k, .msr_fp, .fmov1, .fimm,
                        .pauth_nop, .xpac, .mrs_cntvct => .pure_no_flags,
                        .mrs_nzcv, .fcsel => .pure_reads_flags,
                        .msr_nzcv, .fcmp, .fjcvtzs => .direct_nzcv,
                        .fccmp => .direct_nzcv_reads,
                        else => .may_exit,
                    };
                }
                break :blk .fallback_generic;
            }
            if (@import("atomic.zig").decode(raw)) |a| {
                break :blk if (@import("atomic.zig").enabled(e, a)) .may_exit else .fallback_generic;
            }
            if (ops.xzrLoad(@truncate(raw), o.imm)) |l| {
                break :blk if (jit.mem.supported(l)) .may_exit else .fallback_generic;
            }
            if (vec.decode(raw)) |vv| {
                if (vec.enabled(e, vv)) break :blk if (vecPureNoExit(vv.k)) .pure_no_flags else .may_exit;
                break :blk .fallback_generic;
            }
            if (crc.decode(raw)) |cc| {
                break :blk if (crc.enabled(e, cc)) .pure_no_flags else .fallback_generic;
            }
            break :blk .fallback_generic;
        },
    };
}

/// Statically determine whether member `b` (prefix `o`) reads live-in NZCV or
/// commits `l_nzcv` to `regs.nzcv` on any path (exits, handbacks, direct writes).
pub fn analyzeMember(e: *Emit, b: *const kwemu.Block, o: []const Op, full: bool, self_loop: bool) MemberFlags {
    const ri_opt: ?usize = if (kwv31.ret_dead_nzcv and full and !self_loop and kwv31.inSharedCache(b.pc)) retIndex(e, o) else null;
    const ri = ri_opt orelse {
        const bu = jit.blockUse(o);
        return .{ .reads_live_in = bu.flags_read, .needs_commit = bu.flags_write };
    };
    var ret_pc = b.pc;
    for (o[0..ri]) |op| ret_pc = ops.nextPc(op, ret_pc);
    if (!kwv31.inSharedCache(ret_pc)) {
        const bu = jit.blockUse(o);
        return .{ .reads_live_in = bu.flags_read, .needs_commit = bu.flags_write };
    }

    var skip_end: [64]u8 = @splat(0);
    jit.computeShortIf(e, o, b.pc, &skip_end);

    var dirty = false;
    var is_const_eq = false;
    var consumed_by_branch = false;
    var out: MemberFlags = .{};

    var k: usize = 0;
    while (k < ri) {
        const op = o[k];
        if (k < 64 and skip_end[k] != 0 and skip_end[k] <= ri) {
            const j: usize = skip_end[k];
            if (op.h == .b_far) {
                out.needs_commit = true;
                dirty = false;
                is_const_eq = false;
                consumed_by_branch = false;
                k = j;
                continue;
            }
            if (op.h == .bcond_x) {
                const cmask = @as(u16, op.d) | (@as(u16, op.e) << 8);
                if (cmask != 0xffff) {
                    if (!dirty) out.reads_live_in = true else consumed_by_branch = true;
                }
            }
            for (o[k + 1 .. j]) |bo| switch (classifyOp(e, bo)) {
                .pure_no_flags => {},
                .pure_reads_flags => if (!dirty) {
                    out.reads_live_in = true;
                },
                .lazy_write, .lazy_ccmp, .direct_nzcv, .direct_nzcv_reads, .may_exit, .fallback_generic => {
                    if (dirty) out.needs_commit = true;
                },
            };
            k = j;
            continue;
        }
        if (op.h == .bcond_x) {
            const cmask = @as(u16, op.d) | (@as(u16, op.e) << 8);
            if (cmask != 0xffff and !dirty) out.reads_live_in = true;
            if (dirty) out.needs_commit = true;
            if (cmask != 0xffff and dirty) consumed_by_branch = true;
            k += 1;
            continue;
        }
        switch (classifyOp(e, op)) {
            .pure_no_flags => {},
            .pure_reads_flags => if (!dirty) {
                out.reads_live_in = true;
            },
            .lazy_write => {
                dirty = true;
                is_const_eq = isConstEq(op);
                consumed_by_branch = false;
            },
            .lazy_ccmp => {
                if (!dirty) out.reads_live_in = true;
                dirty = true;
                is_const_eq = false;
                consumed_by_branch = false;
            },
            .direct_nzcv => {
                out.needs_commit = true;
                dirty = false;
                is_const_eq = false;
                consumed_by_branch = false;
            },
            .direct_nzcv_reads => {
                if (!dirty) out.reads_live_in = true;
                out.needs_commit = true;
                dirty = false;
                is_const_eq = false;
                consumed_by_branch = false;
            },
            .may_exit => {
                if (dirty) out.needs_commit = true;
            },
            .fallback_generic => {
                if (dirty) out.needs_commit = true;
                dirty = false;
                is_const_eq = false;
                consumed_by_branch = false;
            },
        }
        k += 1;
    }
    const elides_at_ret = dirty and (is_const_eq or consumed_by_branch);
    if (dirty and !elides_at_ret) out.needs_commit = true;
    return out;
}

''')
    edit(alu, '''    e.x.alu = x;
}''', '''    if (kwv31.ret_dead_nzcv) {
        if (retIndex(e, o)) |ri| {
            if (x.last != 0) {
                const lk: usize = @ctz(x.last);
                if (lk < ri) {
                    var ok = isConstEq(o[lk]);
                    var m: usize = lk + 1;
                    while (m < ri) : (m += 1) {
                        const mo = o[m];
                        if (mo.h == .bcond_x) {
                            const cmask = @as(u16, mo.d) | (@as(u16, mo.e) << 8);
                            if (cmask != 0xffff) ok = true;
                        } else if (mo.h == .b_far and m < 64 and jit.objc.end(o[0..@min(o.len, 64)], m) != 0) {
                            ok = false;
                            break;
                        } else if (exactFlagOp(e, mo)) {
                            ok = false;
                            break;
                        }
                    }
                    x.ret_elide_last = ok;
                }
            }
        }
    }
    e.x.alu = x;
}''')
    edit(alu, '''fn produced(e: *Emit, at: At, kind: Kind, bk: ?u64, ccmp: bool, def: u4) void {
    e.x.alu.kind = kind;
    e.x.alu.bk = bk;
    e.x.alu.ccmp = ccmp;
    e.x.alu.def = def;
    e.x.alu.synced = kind == .exact;
    const last = at.k < 64 and e.x.alu.last & (@as(u64, 1) << @intCast(at.k)) != 0;
    if (last and (!at.self_loop or e.rg != null) and !e.x.alu.synced) {
        e.site = 3;
        materialise(e);
        e.set(cm.l_nzcv);
        e.x.alu.synced = true;
    }
}''', '''fn produced(e: *Emit, at: At, kind: Kind, bk: ?u64, ccmp: bool, def: u4) void {
    e.x.alu.kind = kind;
    e.x.alu.bk = bk;
    e.x.alu.ccmp = ccmp;
    e.x.alu.def = def;
    e.x.alu.synced = kind == .exact;
    e.x.alu.consumed_by_branch = false;
    const last = at.k < 64 and e.x.alu.last & (@as(u64, 1) << @intCast(at.k)) != 0;
    const defer_ret = kwv31.ret_dead_nzcv and e.x.alu.ret_elide_last and
        !at.self_loop and kwv31.inSharedCache(at.b.pc) and kwv31.inSharedCache(at.pc);
    if (last and (!at.self_loop or e.rg != null) and !e.x.alu.synced and !defer_ret) {
        if (kwv31.ret_dead_nzcv) std.debug.assert(e.use.?.flags_write);
        e.site = 3;
        materialise(e);
        e.set(cm.l_nzcv);
        e.x.alu.synced = true;
    }
}''')
    edit(alu, '''pub fn exactNow(e: *Emit) void {
    e.x.alu.kind = .exact;
    e.x.alu.bk = null;
    e.x.alu.ccmp = false;
    e.x.alu.synced = true;
    e.x.alu.fr_deferred = false;
}

pub fn sync(e: *Emit) void {
    if (e.x.alu.synced) return;
    materialise(e);
    e.set(cm.l_nzcv);
}''', '''pub fn exactNow(e: *Emit) void {
    e.x.alu.kind = .exact;
    e.x.alu.bk = null;
    e.x.alu.ccmp = false;
    e.x.alu.synced = true;
    e.x.alu.fr_deferred = false;
    e.x.alu.consumed_by_branch = false;
}

pub fn markBranchConsumed(e: *Emit, cond_mask: u16) void {
    if (!kwv31.ret_dead_nzcv) return;
    if (cond_mask != 0xffff and !e.x.alu.synced) e.x.alu.consumed_by_branch = true;
}

pub fn canElideRetSync(e: *const Emit, at: At) bool {
    if (!kwv31.ret_dead_nzcv) return false;
    if (!kwv31.inSharedCache(at.b.pc) or !kwv31.inSharedCache(at.pc)) return false;
    if (e.x.alu.synced) return false;
    return (kwv31.pac_fold and e.x.alu.kind == .const_eq) or e.x.alu.consumed_by_branch;
}

pub fn markElided(e: *Emit) void {
    exactNow(e);
}

pub fn sync(e: *Emit) void {
    if (e.x.alu.synced) return;
    if (kwv31.ret_dead_nzcv) std.debug.assert(e.use.?.flags_write);
    materialise(e);
    e.set(cm.l_nzcv);
}''')

    # emit.zig: pure computeShortIf, markBranchConsumed after short-if, syncRet, refineFlagsUse
    edit(emit, '''/// Plan non-overlapping inline short forward `if`-skips inside `o[0..o.len]`.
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
        const objc_end = objc.end(o[0..n], k);
        if (objc_end != 0) {
            e.x.skip_end[k] = @intCast(objc_end);
            k = objc_end;
            continue;
        }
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
}''', '''/// Pure helper shared by `planShortIf` and v31 `alu.analyzeMember`.
pub fn computeShortIf(e: *Emit, o: []const Op, start_pc: u64, out_skip: *[64]u8) void {
    out_skip.* = @splat(0);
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
        const objc_end = objc.end(o[0..n], k);
        if (objc_end != 0) {
            out_skip[k] = @intCast(objc_end);
            k = objc_end;
            continue;
        }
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
                    out_skip[k] = @intCast(found);
                    k = found;
                    continue;
                }
            }
        }
        k += 1;
    }
}

/// Plan non-overlapping inline short forward `if`-skips inside `o[0..o.len]`.
pub fn planShortIf(e: *Emit, o: []const Op, start_pc: u64) void {
    e.x.in_skip_if = false;
    e.x.skip_limit = 0;
    computeShortIf(e, o, start_pc, &e.x.skip_end);
}''')
    edit(emit, '''    e.close();
    return mpc;
}''', '''    e.close();
    if (kwv31.ret_dead_nzcv and o[k].h == .bcond_x)
        alu.markBranchConsumed(e, @as(u16, o[k].d) | (@as(u16, o[k].e) << 8));
    return mpc;
}''')
    edit(emit, '''pub fn sync(e: *Emit) void {
    vec.sync(e); // a pending AESE/AESD (never with stale locals)
    if (e.x.stale) reload(e); // on this path only
    alu.sync(e);
    bits.sync(e);
    mem.sync(e);
    branch.sync(e);
}''', '''pub fn sync(e: *Emit) void {
    vec.sync(e); // a pending AESE/AESD (never with stale locals)
    if (e.x.stale) reload(e); // on this path only
    alu.sync(e);
    bits.sync(e);
    mem.sync(e);
    branch.sync(e);
}

pub fn syncRet(e: *Emit, at: At) void {
    vec.sync(e);
    if (e.x.stale) reload(e);
    if (alu.canElideRetSync(e, at)) alu.markElided(e) else alu.sync(e);
    bits.sync(e);
    mem.sync(e);
    branch.sync(e);
}

pub fn refineFlagsUse(e: *Emit, cpu: *Cpu, rg: ?*const jc.Region, members: []const u8, single_b: ?*const Block, single_u: usize, single_self_loop: bool, use: *Use) void {
    if (!kwv31.ret_dead_nzcv) return;
    if (!use.flags_write and !use.flags_read) return;
    var any_commit = false;
    var any_live_in = false;
    if (rg) |r| {
        for (members) |m| {
            const mb = r.block(m);
            const all = ops(cpu, mb);
            var u: usize = 0;
            while (u < all.len and supported(all[u])) u += 1;
            const sl = u == all.len and selfLoop(all[all.len - 1], mb);
            const mf = alu.analyzeMember(e, mb, all[0..u], u == all.len, sl);
            any_commit = any_commit or mf.needs_commit;
            any_live_in = any_live_in or mf.reads_live_in;
            if (any_commit and any_live_in) return;
        }
    } else {
        const b = single_b.?;
        const all = ops(cpu, b);
        const mf = alu.analyzeMember(e, b, all[0..single_u], single_u == all.len, single_self_loop);
        any_commit = mf.needs_commit;
        any_live_in = mf.reads_live_in;
    }
    if (!any_commit) {
        use.flags_write = false;
        if (!any_live_in) use.flags_read = false;
    }
}''')

    # branch.zig: markBranchConsumed on bcond_x fall-through, syncRet on RET
    before(branch, 'const gen = @import("generic.zig");', 'const kwv31 = @import("../kwv31.zig");\n')
    edit(branch, '''        .bcond_x, .cbz_x, .tbz_x => {
            taken(e, o);
            e.open(W.@"if", W.void_t);
            if (e.rg) |rg| e.regionSide(rg, o.imm, at.k, at.b) else {
                e.exit(o.imm, jc.code_side + at.k);
                e.brExit();
            }
            e.close();
        },''', '''        .bcond_x, .cbz_x, .tbz_x => {
            taken(e, o);
            e.open(W.@"if", W.void_t);
            if (e.rg) |rg| e.regionSide(rg, o.imm, at.k, at.b) else {
                e.exit(o.imm, jc.code_side + at.k);
                e.brExit();
            }
            e.close();
            if (kwv31.ret_dead_nzcv and o.h == .bcond_x) alu.markBranchConsumed(e, mask(o));
        },''')
    edit(branch, '''        .br, .blr => {
            jit.sync(e);''', '''        .br, .blr => {
            if (kwv31.ret_dead_nzcv and o.h == .br and o.b == 30 and o.c == 0)
                jit.syncRet(e, at)
            else
                jit.sync(e);''')

    # generic.zig: syncRet on RETAA / RETAB
    before(generic, 'const alu = @import("alu.zig");', 'const kwv31 = @import("../kwv31.zig");\n')
    edit(generic, '''        .pauth_br => {
            // Note: tier.zig appends a synthetic .goto after every .generic terminator,
            // so we must branch out (or dispatch to a region member) directly here rather
            // than falling through into that .goto.
            jit.sync(e);''', '''        .pauth_br => {
            // Note: tier.zig appends a synthetic .goto after every .generic terminator,
            // so we must branch out (or dispatch to a region member) directly here rather
            // than falling through into that .goto.
            const pauth_raw = jit.ops(e.cpu(), at.b)[at.k].aux();
            if (kwv31.ret_dead_nzcv and (pauth_raw == 0xd65f_0bff or pauth_raw == 0xd65f_0fff))
                jit.syncRet(e, at)
            else
                jit.sync(e);''')

    # jitcore.zig: refineFlagsUse in emitModuleEx & emitRegionV2; clean alu state after emitMember
    edit(jc, '''            var use = I.blockUse(all[0..u]);
            if (rg) |r| regionUse(cpu, r, &use);''', '''            var use = I.blockUse(all[0..u]);
            if (rg) |r| regionUse(cpu, r, &use);
            if (comptime @hasDecl(I, "refineFlagsUse")) {
                if (rg) |r| {
                    var all_idx: [max_members]u8 = undefined;
                    for (0..r.n) |m| all_idx[m] = @intCast(m);
                    I.refineFlagsUse(&e, cpu, r, all_idx[0..r.n], null, 0, false, &use);
                } else {
                    I.refineFlagsUse(&e, cpu, null, &.{}, b, u, self_loop, &use);
                }
            }''')
    edit(jc, '''                var use: Use = .{};
                for (list[0..k]) |m| {
                    const all = I.ops(cpu, rg.block(m));
                    var u: usize = 0;
                    while (u < all.len and I.supported(all[u])) u += 1;
                    use.add(I.blockUse(all[0..u]));
                }''', '''                var use: Use = .{};
                for (list[0..k]) |m| {
                    const all = I.ops(cpu, rg.block(m));
                    var u: usize = 0;
                    while (u < all.len and I.supported(all[u])) u += 1;
                    use.add(I.blockUse(all[0..u]));
                }
                if (comptime @hasDecl(I, "refineFlagsUse")) {
                    I.refineFlagsUse(&e, cpu, rg, list[0..k], null, 0, false, &use);
                }''')
    edit(jc, '''        fn emitMember(e: *Emit, cpu: *Cpu, rg: *Region, m: usize) void {''', '''        fn emitMember(e: *Emit, cpu: *Cpu, rg: *Region, m: usize) void {
            defer if (comptime @hasDecl(I, "alu")) I.alu.exactNow(e);''')

name = 'kw-v31-opt-test.zig'
tests = (Path(__file__).parent / name).read_text()
files[tree / name] = tests
files[jit / name] = tests.replace('src/a64/', '../')
files[jit / 'tests.zig'] = read(jit / 'tests.zig') + '''
comptime {
    _ = @import("kw-v31-opt-test.zig").Integration(mach, tier, kwemu, jc, @import("emit.zig"), @import("kw-v27-leaf-test.zig"));
}
'''

for path, source in files.items():
    path.write_text(source)
print(f'Applied kw-v31-opt (pac_fold={pac_fold}, ret_dead_nzcv={ret_dead_nzcv})')
