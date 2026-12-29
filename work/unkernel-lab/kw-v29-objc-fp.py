# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v29: compiled objc_msgSend, objc_retain and objc_release, and floating point.

  KW_V29_...=0|1 python3 kw-v29-objc-fp.py <kwemu tree>

After kw-v27-codegen.py, before kw-v26-emitter.py. All switches default to 1; with all of
them 0 the tree does not change.

KW_V29_JIT_OBJC=1     compiled code takes a cache hit of an objc_msgSend that
                      kw-v27-leaf.py marked in one step (src/a64/jit/objc.zig)
KW_V29_JIT_OBJC_RC=1  and the inline count of objc_retain_xN and objc_release_xN
                      (needs JIT_OBJC)
KW_V29_FP_V128=1      scalar loads and stores of V registers without a way through
                      general registers, shorter checks of FP results, NaNs in FCMP and
                      FCCMP, exact fused multiply-adds of doubles while FPSR.IXC is
                      clear, and SDOT and UDOT (FEAT_DotProd)

What else upstream has here came with kw-v24-opt.py: FMADD on v128 operands, FMULX, FRECPS,
FRSQRTS, FCVT and FCVTL of halves, LD1-LD4 and ST1-ST4 of a lane, LD1R-LD4R, and an
interpreter call for just the op whose result fails its check. Upstream compiles a module
for an "FP level" and needed that call so that a NaN does not lower it; here are no levels.
"""
import os
from pathlib import Path
import re
import sys


def flag(name):
    value = os.environ.get('KW_V29_' + name, '1')
    if value not in ('0', '1'):
        raise ValueError(f'KW_V29_{name} must be 0 or 1')
    return value == '1'


flags = {name: flag(name) for name in ('JIT_OBJC', 'JIT_OBJC_RC', 'FP_V128', 'FP_INF')}
flags['JIT_OBJC_RC'] &= flags['JIT_OBJC']
tree = Path(sys.argv[1]).resolve()


def edit(rel, replacements):
    p = tree / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


OBJC = r'''// SPDX-License-Identifier: GPL-2.0-only
//! KW_V29_JIT_OBJC: compiled code runs the fast paths of objc.zig as the interpreter does,
//! in one step in place of the ops that follow a marked b_far. Where one does not apply
//! nothing has changed, and the code leaves as a side exit to the branch's target: the
//! original function's instructions, in a block of their own that all callers share.
//! (With those ops kept in line behind each fast path a module was larger than without
//! the fast paths, and slower.)

const builtin = @import("builtin");
const objc = @import("../objc.zig");
const ops = @import("../ops.zig");
const c = @import("../common.zig");
const kwemu = @import("../../emu/kwemu.zig");
const jc = @import("../../emu/jitcore.zig");
const jit = @import("emit.zig");
const cm = @import("common.zig");
const Op = ops.Op;
const Emit = jit.Emit;
const W = jc.W;

pub const rc = @RC@;
/// The tests count the fast paths compiled.
pub var emitted: [4]u64 = @splat(0);

fn kind(o: Op) objc.Fast {
    if (o.h != .b_far) return .none;
    const fast: objc.Fast = @enumFromInt(o.a >> 5 & 3);
    return if (rc or fast == .send) fast else .none;
}

/// The BR or RET that ends the fast path that starts at op k of `o` (0: there is none).
pub fn end(o: []const Op, k: usize) usize {
    const j = k + 1 + objc.length(kind(o[k]));
    return if (j > k + 1 and j < o.len) j else 0;
}

const l_host = cm.l_t;
const l_isa = cm.l_t + 1;
const l_class = cm.l_t + 2;
const l_cache = cm.l_t + 3;
const l_first = cm.l_t + 4;
const l_new = cm.l_t + 5;
const l_key = cm.l_t + 6;
const l_left = cm.l_t + 7;
const l_out = cm.l_e; // no probe follows a commit
const dtlb_mask: u64 = (@typeInfo(@FieldType(@FieldType(kwemu.Cpu, "priv"), "tlb_r")).array.len - 1) << 4;

fn binary(e: *Emit, l: u32, k: u64, opc: u8) void {
    e.get(l);
    e.k64(k);
    e.op(opc);
}
/// Leave the fast path if the i32 on the stack is not 0.
fn guard(e: *Emit) void {
    e.hintBr(false);
    e.uleb(0);
}
/// l_va is the i64 on the stack; leave its host address on the stack, or the fast path
/// if the data TLB does not have all `size` bytes there (1: they are aligned).
fn probe(e: *Emit, tlb: u64, size: u64) void {
    probeAt(e, tlb, size, 0);
}
fn probeAt(e: *Emit, tlb: u64, size: u64, depth: u32) void {
    e.set(cm.l_va);
    e.get(jc.l_cpu);
    binary(e, cm.l_va, 8, W.i64_shr_u);
    e.k64(dtlb_mask);
    e.op(W.i64_and);
    e.op(W.i64_add);
    e.tee(cm.l_e);
    e.addr();
    e.mem(W.i64_load, 3, tlb);
    e.get(cm.l_va);
    if (size > 1) {
        e.k64(size - 1);
        e.op(W.i64_add);
    }
    e.k64(12);
    e.op(W.i64_shr_u);
    e.op(W.i64_ne);
    e.hintBr(false);
    e.uleb(depth);
    e.get(cm.l_e);
    e.addr();
    e.mem(W.i64_load, 3, tlb + 8);
    e.get(cm.l_va);
    e.op(W.i64_add);
    e.addr();
}

/// objc.send: a hit in the first bucket or, as the loop there, in one before it.
fn send(e: *Emit) void {
    cm.get(e, 0);
    e.k64(0);
    e.op(W.i64_le_s); // nil or tagged
    guard(e);
    cm.get(e, 0);
    probe(e, jc.tlb_r_off, 8);
    e.mem(W.i64_load, 3, 0);
    e.tee(l_isa);
    e.k64(0x7f_ffff_ffff_fff8);
    e.op(W.i64_and);
    e.tee(l_class);
    e.k64(0x10);
    e.op(W.i64_add);
    probe(e, jc.tlb_r_off, 1);
    e.mem(W.i64_load, 3, 0);
    e.tee(l_cache);
    e.op(W.i32_wrap);
    e.k32(1);
    e.op(W.i32_and); // built into the shared cache: another layout
    guard(e);
    cm.get(e, 1);
    cm.get(e, 1);
    e.k64(7);
    e.op(W.i64_shr_u);
    e.op(W.i64_xor);
    binary(e, l_cache, 48, W.i64_shr_u);
    e.op(W.i64_and);
    e.tee(l_first);
    e.k64(4);
    e.op(W.i64_shl);
    binary(e, l_cache, 0xffff_ffff_ffff, W.i64_and);
    e.op(W.i64_add);
    e.set(cm.l_va);
    e.get(jc.l_jl);
    e.set(l_left);
    e.open(W.loop, W.void_t);
    e.get(cm.l_va);
    probeAt(e, jc.tlb_r_off, 16, 1);
    if (e.mem32) e.op(W.i64_ext_u);
    e.tee(l_host);
    e.addr();
    e.mem(W.i64_load, 3, 8);
    e.tee(l_key);
    cm.get(e, 1);
    e.op(W.i64_ne);
    e.open(W.@"if", W.void_t);
    // The next bucket: 6 more instructions, charged with the hit. Not past the array's
    // start, not after an empty one, not without the budget.
    e.get(l_key);
    e.op(W.i64_eqz);
    e.get(cm.l_va);
    binary(e, l_cache, 0xffff_ffff_ffff, W.i64_and);
    e.op(W.i64_le_u);
    e.op(W.i32_or);
    binary(e, l_left, 6, W.i64_lt_u);
    e.op(W.i32_or);
    e.hintBr(false);
    e.uleb(2);
    binary(e, l_left, 6, W.i64_sub);
    e.set(l_left);
    binary(e, cm.l_va, 16, W.i64_sub);
    e.set(cm.l_va);
    e.op(W.br);
    e.uleb(1);
    e.close();
    e.close();
    e.get(l_left);
    e.set(jc.l_jl);
    e.get(l_host);
    e.addr();
    e.mem(W.i64_load, 3, 0);
    commit(e, 17);
    cm.get(e, 1);
    commit(e, 9);
    binary(e, l_cache, 0xffff_ffff_ffff, W.i64_and);
    cm.get(e, 1);
    e.op(W.i64_xor);
    e.get(l_class);
    e.op(W.i64_xor);
    commit(e, 10);
    binary(e, l_cache, 48, W.i64_shr_u);
    commit(e, 11);
    e.get(l_first);
    commit(e, 12);
    binary(e, cm.l_va, 16, W.i64_sub);
    commit(e, 13);
    e.get(l_isa);
    commit(e, 14);
    e.get(l_class);
    commit(e, 15);
    e.get(l_class);
    commit(e, 16);
}

/// objc.retain and objc.release.
fn count(e: *Emit, n: u8, release: bool) void {
    const one = 1 << 56;
    cm.get(e, n);
    e.k64(0);
    e.op(W.i64_le_s);
    cm.get(e, n);
    e.op(W.i32_wrap);
    e.k32(7);
    e.op(W.i32_and);
    e.op(W.i32_or);
    guard(e);
    cm.get(e, n);
    probe(e, jc.tlb_w_off, 1);
    if (e.mem32) e.op(W.i64_ext_u);
    e.tee(l_host);
    e.addr();
    e.mem(W.i64_load, 3, 0);
    e.tee(l_isa);
    e.k64(0x7ff_ffff_fff8);
    e.op(W.i64_and);
    e.tee(l_class);
    e.k64(0x20);
    e.op(W.i64_add);
    probe(e, jc.tlb_r_off, 1);
    // The default retain and release (bit 2), and a count in the isa (its bit 0).
    e.mem(W.i64_load, 3, 0);
    e.k64(2);
    e.op(W.i64_shr_u);
    e.get(l_isa);
    e.op(W.i64_and);
    e.op(W.i32_wrap);
    e.k32(1);
    e.op(W.i32_and);
    e.op(W.i32_eqz);
    binary(e, l_isa, if (release) 0 -% @as(u64, one) else one, W.i64_add);
    e.set(l_new);
    // isa >> 55: twice the count, and 1 if there is more of it in a side table
    binary(e, l_isa, 55, W.i64_shr_u);
    if (release) {
        e.k64(2);
        e.op(W.i64_le_u);
    } else {
        e.op(W.i64_eqz);
        binary(e, l_new, one, W.i64_lt_u);
        e.op(W.i32_or);
    }
    e.op(W.i32_or);
    guard(e);
    e.get(l_host);
    e.addr();
    if (c.smp) {
        e.get(l_isa);
        e.get(l_new);
        e.ops(&.{ 0xfe, 0x49, 3, 0 }); // i64.atomic.rmw.cmpxchg
        e.get(l_isa);
        e.op(W.i64_ne);
        guard(e);
    } else {
        e.get(l_new);
        e.mem(W.i64_store, 3, 0);
    }
    // x0 last: xN may be x0, and x1, x2, x16 and x17 are not xN (objc.starts).
    e.get(l_isa);
    commit(e, 1);
    if (release) {
        e.get(l_class);
        commit(e, 2);
    }
    e.get(l_isa);
    commit(e, 16);
    if (release) binary(e, l_new, 55, W.i64_shr_u) else e.get(l_new);
    commit(e, 17);
    if (n != 0) {
        cm.get(e, n);
        commit(e, 0);
    }
}

/// What the fast path at op k of `o` reads. What it writes is not in a module's Use:
/// see `commit`.
pub fn usage(o: []const Op, k: usize) jit.Use {
    return if (kind(o[k]) == .send) cm.rd(0).with(cm.rd(1)) else cm.rd(o[k + 1].b);
}

/// Pop the i64 on the stack into register `slot`. Where no other op of the module writes
/// it, struct kw_regs has the register all the time, and no entry, exit or branch of the
/// module needs to move it.
fn commit(e: *Emit, slot: u8) void {
    const use = e.use.?;
    const flags = slot == ops.nzcv_slot;
    const bit = @as(u32, 1) << @intCast(if (flags) 0 else slot);
    if (if (flags) use.flags_write else use.write & bit != 0) return e.set(cm.local(slot));
    e.set(l_out);
    e.get(jc.l_x);
    e.addr();
    e.get(l_out);
    if (flags) e.mem(W.i64_store32, 2, cm.off(slot)) else e.mem(W.i64_store, 3, cm.off(slot));
    if (if (flags) use.flags_read else use.read & bit != 0) {
        e.get(l_out);
        e.set(cm.local(slot));
    }
}

/// What follows op k of `o`, a marked b_far, up to its BR or RET.
pub fn emit(e: *Emit, o: []const Op, k: usize, b: *const kwemu.Block) void {
    const fast = kind(o[k]);
    e.open(W.block, W.void_t);
    e.open(W.block, W.void_t);
    if (fast == .send) send(e) else count(e, o[k + 1].b, fast == .release);
    e.k64(0b0110 << 28); // the last CMP was equal
    commit(e, ops.nzcv_slot);
    e.op(W.br);
    e.uleb(1);
    e.close();
    // Out of the region even if the target is a member of it: the region's plan has no
    // edge from here, so that member may have no entry that charges its instructions.
    if (e.rg != null) {
        binary(e, jc.l_jl, b.ninsn - (k + 1), W.i64_add);
        e.set(jc.l_jl);
    }
    e.exit(o[k].imm, if (e.rg != null) jc.code_done_side else jc.code_side + k);
    e.brExit();
    e.close();
    if (builtin.is_test) emitted[@intFromEnum(fast)] += 1;
}
'''

if flags['JIT_OBJC']:
    (tree / 'src/a64/jit/objc.zig').write_text(OBJC.replace('@RC@', str(flags['JIT_OBJC_RC']).lower()))
    edit('src/a64/objc.zig', [('''fn read(cpu: *Cpu, va: u64) ?u64 {''', '''/// The ops of a fast path before its BR or RET.
pub fn length(fast: Fast) usize {
    return switch (fast) {
        .none => 0,
        .send => send_len - 1,
        .retain => retain_words.len - 1,
        .release => release_words.len - 1,
    };
}

fn read(cpu: *Cpu, va: u64) ?u64 {''')])
    edit('src/a64/jit/emit.zig', [
        ('const crc = @import("crc.zig");\n', 'const crc = @import("crc.zig");\npub const objc = @import("objc.zig");\n'),
        ('''    while (k + 2 < n) {
        const op = o[k];
''', '''    while (k + 2 < n) {
        const op = o[k];
        const objc_end = objc.end(o[0..n], k);
        if (objc_end != 0) {
            e.x.skip_end[k] = @intCast(objc_end);
            k = objc_end;
            continue;
        }
'''),
        ('''pub fn blockUse(o: []const Op) Use {
    var u: Use = .{};
    for (o) |x| u.add(usage(x));
    return u;
}
''', '''pub fn blockUse(o: []const Op) Use {
    var u: Use = .{};
    var k: usize = 0;
    while (k < o.len) {
        u.add(usage(o[k]));
        // as planShortIf finds them
        const j = if (k < 64) objc.end(o[0..@min(o.len, 64)], k) else 0;
        if (j != 0) u.add(objc.usage(o, k));
        k = @max(j, k + 1);
    }
    return u;
}
'''),
        ('''    const skip_n: u64 = @intCast(j - k - 1);
    branch.taken(e, o[k]);
''', '''    if (o[k].h == .b_far) {
        emitOp(e, o[k], k, pc_k, b, self_loop);
        objc.emit(e, o, k, b);
        alu.exactNow(e);
        return o[k].imm + 4 * (j - k - 1);
    }
    const skip_n: u64 = @intCast(j - k - 1);
    branch.taken(e, o[k]);
'''),
    ])

if flags['FP_V128']:
    edit('include/kw_emu.h', [('#define KW_ISA_ASIMDHP	(1ULL << 13)	/* AdvSIMD half-precision FP (HWCAP_ASIMDHP) */\n', '#define KW_ISA_ASIMDHP	(1ULL << 13)	/* AdvSIMD half-precision FP (HWCAP_ASIMDHP) */\n#define KW_ISA_DOTPROD	(1ULL << 14)	/* SDOT, UDOT (HWCAP_ASIMDDP) */\n')])
    edit('src/a64/common.zig', [
        ('fphp = 12, asimdhp = 13 };', 'fphp = 12, asimdhp = 13, dotprod = 14 };'),
        ('| featureBit(.asimdhp);', '| featureBit(.asimdhp) | featureBit(.dotprod);'),
    ])
    edit('src/a64/run.zig', [
        ('"fphp", "asimdhp" }', '"fphp", "asimdhp", "dotprod" }'),
        ('kw_h.KW_ISA_ASIMDHP })', 'kw_h.KW_ISA_ASIMDHP, kw_h.KW_ISA_DOTPROD })'),
        ('.fields.len == 14);', '.fields.len == 15);'),
    ])
    edit('src/a64/branch.zig', [
        ('/// SHA3 1. RDM, SM3/SM4, DotProd, FHM, TS, RNDR are 0.', '/// SHA3 1, DP 1. RDM, SM3/SM4, FHM, TS, RNDR are 0.'),
        ('    if (c.has(s, .sha3)) v |= 1 << 32;\n', '    if (c.has(s, .sha3)) v |= 1 << 32;\n    if (c.has(s, .dotprod)) v |= 1 << 44;\n'),
    ])
    edit('src/a64/tests_excl.zig', [
        ('    if (isa & fb(.sha3) != 0) isar0 |= 1 << 32;\n', '    if (isa & fb(.sha3) != 0) isar0 |= 1 << 32;\n    if (isa & fb(.dotprod) != 0) isar0 |= 1 << 44;\n'),
    ])
    edit('src/a64/simd_int.zig', [('/// FPSR.QC |= qc (call', '''/// SDOT, UDOT: each 32-bit lane of d plus the four products of the bytes of n and m in it;
/// `nl` lanes, the others zero.
pub fn dot(n: u128, m: u128, d: u128, signed: bool, nl: usize) u128 {
    const a = c.lanes(u8, n);
    const b = c.lanes(u8, m);
    const acc = c.lanes(u32, d);
    var r: [4]u32 = @splat(0);
    for (0..nl) |i| {
        var sum: i32 = 0;
        for (4 * i..4 * i + 4) |j| {
            const x: i32 = if (signed) @as(i8, @bitCast(a[j])) else a[j];
            const y: i32 = if (signed) @as(i8, @bitCast(b[j])) else b[j];
            sum += x * y;
        }
        r[i] = acc[i] +% @as(u32, @bitCast(sum));
    }
    return c.fromLanes(u32, r);
}
/// FPSR.QC |= qc (call''')])
    edit('src/a64/simd_arith.zig', [('    return c.ill(s, inst); // three same extra, unallocated\n}\n', '''    if (inst & 0x9f20_8400 == 0x0e00_8400) return threeSameExtra(s, inst);
    return c.ill(s, inst);
}

/// SDOT (U = 0), UDOT (U = 1): opcode 0010, size 10. The other forms are ILLEGAL.
fn threeSameExtra(s: c.St, inst: u32) c.Exit {
    if (c.bits(inst, 14, 11) != 0b0010 or c.bits(inst, 23, 22) != 2 or !c.has(s, .dotprod)) return c.ill(s, inst);
    const d = c.rd(inst);
    c.setVq(s, d, si.dot(c.vq(s, c.rn(inst)), c.vq(s, c.rm(inst)), c.vq(s, d), !c.bit(inst, 29), if (c.bit(inst, 30)) 4 else 2));
    return .next;
}
''')])
    edit('src/a64/simd_long.zig', [
        ('return fp.indexed(s, inst);\n', '''return fp.indexed(s, inst);
    if (opcode == 0b1110 and !sc and size == 2 and c.has(s, .dotprod)) { // SDOT, UDOT
        const element = (@as(usize, @intFromBool(c.bit(inst, 11))) << 1) | @intFromBool(c.bit(inst, 21));
        const rd = c.rd(inst);
        c.setVq(s, rd, si.dot(c.vq(s, c.rn(inst)), si.bcast(c.vq(s, c.rm(inst)), 2, element), c.vq(s, rd), !u, if (q) 4 else 2));
        return .next;
    }
'''),
        ('// DOT (v8.2), SQRDMLSH (v8.1), FMLAL (FP16)', '// SQRDMLSH (v8.1), FMLAL (FP16)'),
    ])

    edit('src/a64/opexec.zig', [
        ('/// jitGeneric for the scalar FP and', '/// The tests count the calls of jitFp.\npub var fp_calls: u64 = 0;\n\n/// jitGeneric for the scalar FP and'),
        ('    const g = decode.route(inst);\n    if (g != .fp', '    if (@import("builtin").is_test) fp_calls += 1;\n    const g = decode.route(inst);\n    if (g != .fp'),
    ])
    edit('src/a64/jit/common.zig', [('    pub const v128_andnot = 0x4f;\n', '''    pub const v128_andnot = 0x4f;
    pub const i32x4_bitmask = 0xa4;
    pub const i64x2_bitmask = 0xc4;
    pub const i32x4_dot_i16x8_s = 0xba;
''')])
    edit('src/a64/jit/mem.zig', [
        ('''            cm.get(e, o.a);
            e.mem(storeOp(size), 0, off);
            if (wb) {
''', '''            if (e.simd and cm.isV(o.a) and size >= 4) {
                cm.getV(e, vreg(o.a));
                vmem(e, if (size == 8) cm.S.v128_store64_lane else cm.S.v128_store32_lane, off);
                e.op(0);
            } else {
                cm.get(e, o.a);
                e.mem(storeOp(size), 0, off);
            }
            if (wb) {
'''),
        ('''            e.mem(loadOp(n, false), 0, off);
            if (o.e == 1) {
                writeback(e, o); // the base is an X register
                invalidateFwdRegs(e, usage(o).write);
            }
            cm.setScalar(e, o.a);
''', '''            const lane = e.simd and n >= 4;
            if (lane) vmem(e, if (n == 8) cm.S.v128_load64_zero else cm.S.v128_load32_zero, off) else e.mem(loadOp(n, false), 0, off);
            if (o.e == 1) {
                writeback(e, o); // the base is an X register
                invalidateFwdRegs(e, usage(o).write);
            }
            if (lane) cm.setV(e, vreg(o.a)) else cm.setScalar(e, o.a);
'''),
    ])

    edit('src/a64/jit/generic.zig', [
        ('const alu = @import("alu.zig");\n', 'const alu = @import("alu.zig");\nconst vec = @import("vec.zig");\n'),
        ('.zero = raw & 8 != 0 };', '.zero = raw & 8 != 0, .op = @intCast(bits(raw, 4, 4)) };'),
        ('return .{ .kind = .fccmp, .n = n, .m = m, .h = h, .d = d & 15,', 'return .{ .kind = .fccmp, .n = n, .m = m, .h = h, .op = @intCast(bits(raw, 4, 4)), .d = d & 15,'),
        ('    /// fcmp: compare with +0.0\n', '    /// fcmp: compare with +0.0 (op 1, in fccmp too: FCMPE)\n'),
        ('''const fpcr_off = cm.off(ops.nzcv_slot) + 4;

pub fn emit(''', '''/// Push the i32 "Vr holds a signalling NaN".
fn isSnan(e: *Emit, r: u8, double: bool) void {
    isNan(e, r, double);
    cm.get(e, vlo(r));
    e.k64(if (double) 12 else 41); // the quiet bit to bit 63
    e.op(W.i64_shl);
    e.k64(0);
    e.op(W.i64_ge_s);
    e.op(W.i32_and);
}

const fpcr_off = cm.off(ops.nzcv_slot) + 4;

pub fn emit('''),
        ('''            // NaNs and denormals flushed by FZ need the interpreter
            // to produce the comparison flags and FPSR.IOC/IDC.
''', '''            // less: N; equal: Z C; greater: C
            e.k64(c.N);
            e.k64(c.Z | c.C);
            e.k64(c.C);
            fp(e, f.n, dbl);
            if (f.zero) fzero(e, dbl) else fp(e, f.m, dbl);
            e.op(if (dbl) W.f64_eq else W.f32_eq);
            e.op(W.select);
            fp(e, f.n, dbl);
            if (f.zero) fzero(e, dbl) else fp(e, f.m, dbl);
            e.op(if (dbl) W.f64_lt else W.f32_lt);
            e.op(W.select);
            e.set(cm.l_t);
            // One branch for all that is not so simple: a NaN, FPCR.FZ (or, in l_fp_st,
            // another rounding mode).
'''),
        ('''                fzOk(e, if (f.zero) &.{f.n} else &.{ f.n, f.m }, dbl, null, .registers);
                e.op(W.i32_eqz);
                e.op(W.i32_or);
            }
            e.open(W.@"if", W.void_t);
            e.handBack(at.k, at.pc);
            e.close();
            // less: N; equal: Z C; greater: C
            e.k64(c.N);
            e.k64(c.Z | c.C);
            e.k64(c.C);
            fp(e, f.n, dbl);
            if (f.zero) fzero(e, dbl) else fp(e, f.m, dbl);
            e.op(if (dbl) W.f64_eq else W.f32_eq);
            e.op(W.select);
            fp(e, f.n, dbl);
            if (f.zero) fzero(e, dbl) else fp(e, f.m, dbl);
            e.op(if (dbl) W.f64_lt else W.f32_lt);
            e.op(W.select);
            e.set(cm.l_nzcv);
''', '''                e.get(jc.l_x);
                e.addr();
                e.mem(W.i32_load, 2, fpcr_off);
                e.k32(@bitCast(c.FPCR_FZ));
                e.op(W.i32_and);
                e.op(W.i32_or);
            }
            e.hintIf(W.void_t, false);
            // A denormal that FZ flushes needs the interpreter, for IDC (before the
            // NaNs: FPCompare flushes its operands first).
            fzOk(e, if (f.zero) &.{f.n} else &.{ f.n, f.m }, dbl, null, .registers);
            e.op(W.i32_eqz);
            e.open(W.@"if", W.void_t);
            e.handBack(at.k, at.pc);
            e.close();
            isNan(e, f.n, dbl);
            if (!f.zero) {
                isNan(e, f.m, dbl);
                e.op(W.i32_or);
            }
            e.open(W.@"if", W.void_t);
            // Unordered: C V, and FPSR.IOC for FCMPE or a signalling NaN.
            comptime std.debug.assert(c.FPSR_IOC == 1);
            e.get(jc.l_x);
            e.addr();
            e.get(jc.l_x);
            e.addr();
            e.mem(W.i32_load, 2, fpsr_off);
            if (f.op == 1) e.k32(1) else {
                isSnan(e, f.n, dbl);
                if (!f.zero) {
                    isSnan(e, f.m, dbl);
                    e.op(W.i32_or);
                }
            }
            e.op(W.i32_or);
            e.mem(W.i32_store, 2, fpsr_off);
            e.k64(c.C | c.V);
            e.set(cm.l_t);
            e.close();
            e.close();
            e.get(cm.l_t);
            e.set(cm.l_nzcv);
'''),
        ('''        if (f.kind == .fsqrt or f.op == 2 or f.op == 3)
            inRangeOrZero(e, t0, dbl)
        else
            inRange(e, t0, dbl);
''', '''        if (f.kind == .fsqrt or f.op == 2 or f.op == 3) {
            // Finite: a tiny sum is exact, and a root is never tiny.
            e.get(t0);
            e.k64(if (dbl) 1 else 33);
            e.op(W.i64_shl);
            e.k64(@as(u64, if (dbl) 0x7ff else 0xff) << (if (dbl) 53 else 56));
            e.op(W.i64_lt_u);
        } else inRange(e, t0, dbl);
'''),
        ('''        cm.setScalar(e, vlo(f.d));
        e.op(W.@"else");
    }
    // t1 = "an exact zero", the operands looked at only for a zero result
''', '''        cm.setScalar(e, vlo(f.d));
        e.op(W.@"else");
    } else {
        // An exact result leaves IXC clear, so without this the interpreter would run the
        // next one too. An inexact one sets it: that happens once.
        inRange(e, t0, true);
        fastFrom(e, t7);
        e.op(W.i32_and);
        fzOk(e, &.{ ln, lm, la }, true, t7, .locals);
        e.op(W.i32_and);
        cm.getV(e, f.a);
        if (neg_a) e.vop(cm.S.f64x2_neg);
        e.set(lq + 1);
        vec.fmaExact(e, cm.vloc(f.n), cm.vloc(f.m), lq + 1, lq, neg_p, false);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        e.get(t0);
        cm.setScalar(e, vlo(f.d));
        e.op(W.@"else");
    }
    // t1 = "an exact zero", the operands looked at only for a zero result
'''),
        ('''    fpSlow(e, f, at);
    e.close();
    if (!dbl) e.close();
    e.close();
}

/// The cold path of FMUL,''', '''    fpSlow(e, f, at);
    e.close();
    e.close();
    e.close();
}

/// The cold path of FMUL,'''),
        ('''/// Anything else calls the interpreter: with FPSR.IXC
/// clear inexactness would need the FMA's error (ErrFma, about 20 more
/// ops), and the state is brief (IXC is sticky). The''', '''/// Anything else calls the interpreter. The'''),
    ])

    edit('src/a64/jit/vec.zig', [
        ('''    /// ORR (x 0), BIC (x 1) (vector, immediate)
''', '''    /// SDOT (x 0), UDOT (x 1), vector and by element
    dot,
    /// ORR (x 0), BIC (x 1) (vector, immediate)
'''),
        ('''    if (raw & 0x9f00_0400 == 0x0f00_0000) return byElem(raw);
    return null;
}
''', '''    if (raw & 0x9f00_0400 == 0x0f00_0000) return byElem(raw);
    if (raw & 0x9fe0_fc00 == 0x0e80_9400) { // SDOT, UDOT (vector)
        var v = regs3(raw, .dot);
        v.x = @intFromBool(bit(raw, 29));
        v.feat = .dotprod;
        return v;
    }
    return null;
}
'''),
        ('''            v.code2 = if (opcode == 0b0110) op_sub[z + 1] else op_add[z + 1];
        },
        else => return null,
''', '''            v.code2 = if (opcode == 0b0110) op_sub[z + 1] else op_add[z + 1];
        },
        0b1110 => { // SDOT, UDOT
            if (z != 2) return null;
            v.k = .dot;
            v.x = @intFromBool(u);
            v.feat = .dotprod;
        },
        else => return null,
'''),
        ('        .bsl, .long, .mla, .sha1c,', '        .bsl, .long, .mla, .dot, .sha1c,'),
        ('''const lq = cm.l_q;
const lw = cm.l_w;
''', '''/// Vd + the products of bytes 0 and 1 of each lane + those of bytes 2 and 3, the bytes
/// widened to 16 bits.
fn dot(e: *Emit, v: V) void {
    get(e, v.d);
    for (0..2) |half| {
        for (0..2) |m| {
            var idx: [16]u8 = undefined;
            for (&idx, 0..) |*x, i| {
                x.* = @intCast(4 * (i % 8 / 2) + 2 * half + i % 2);
                if (m == 1 and v.bc) x.* = v.bidx[x.*];
            }
            const r = if (m == 1) v.m else v.n;
            get(e, r);
            get(e, r);
            shuffle(e, idx);
            vop(e, op_ext[0][2 * v.x]);
        }
        vop(e, cm.S.i32x4_dot_i16x8_s);
    }
    vop(e, op_add[2]);
    vop(e, op_add[2]);
    cm.setVq(e, v.d, v.q);
}

const lq = cm.l_q;
const lw = cm.l_w;
'''),
        ('''        .mla => {
            get(e, v.d);
''', '''        .dot => dot(e, v),
        .mla => {
            get(e, v.d);
'''),
        ('''fn emitFpSingle(e: *Emit, v: V, at: At) void {
''', '''/// Push the i32 "the op with the result r raised no flag but IXC" (nearest rounding, FZ
/// clear): every lane is finite and, where a tiny result may be inexact, at least twice the
/// smallest normal number, or one of `factors` (a product's factors, a quotient's dividend)
/// is zero in it.
fn noFlagButIxc(e: *Emit, r: u32, factors: []const u32, dbl: bool, tmp: u32) void {
    e.get(r);
    e.vop(if (dbl) cm.S.f64x2_abs else cm.S.f32x4_abs);
    if (factors.len != 0) {
        e.tee(tmp);
        if (dbl) k64x2(e, 2 << 52) else k32x4(e, 2 << 23);
        for (factors, 0..) |l, i| {
            e.get(l);
            k128(e, 0, 0);
            e.vop(if (dbl) cm.S.f64x2_eq else cm.S.f32x4_eq);
            if (i != 0) e.vop(v128_or);
        }
        e.vop(cm.S.v128_andnot);
        e.vop(if (dbl) cm.S.f64x2_ge else cm.S.f32x4_ge);
        e.get(tmp);
    }
    if (dbl) k64x2(e, 0x7ff << 52) else k32x4(e, 0xff << 23);
    e.vop(if (dbl) cm.S.f64x2_lt else cm.S.f32x4_lt);
    if (factors.len != 0) e.vop(v128_and);
    e.vop(if (dbl) cm.S.i64x2_bitmask else cm.S.i32x4_bitmask);
    e.k32(if (dbl) 0b11 else 0b1111);
    e.op(W.i32_eq);
}

/// Push the i32 "r, a fused a + n * m (a - n * m if `sub`) of f64x2 locals, is exact" (in
/// lane 0 only unless `both`), for r in range: the errors of the product and of the sum are
/// 0. Factors whose product may have a bit below the smallest denormal count as inexact.
pub fn fmaExact(e: *Emit, n: u32, m: u32, a: u32, r: u32, sub: bool, both: bool) void {
    const p = lq + 4;
    const s = lq + 5;
    const err = lq + 6;
    e.get(n);
    e.get(m);
    e.vop(cm.S.f64x2_mul);
    if (sub) e.vop(cm.S.f64x2_neg);
    e.set(p);
    twoSumV(e, p, a, s, err, lq + 7);
    e.get(s);
    e.get(r);
    e.vop(cm.S.f64x2_ne);
    e.get(err);
    k128(e, 0, 0);
    e.vop(cm.S.f64x2_ne);
    e.vop(v128_or);
    e.get(n);
    e.get(m);
    e.get(p);
    if (!sub) e.vop(cm.S.f64x2_neg);
    e.vop(cm.S.f64x2_relaxed_madd);
    k128(e, 0, 0);
    e.vop(cm.S.f64x2_ne);
    e.vop(v128_or);
    for ([_]u32{ n, m }) |l| {
        e.get(l);
        e.k32(1);
        e.vop(cm.S.i64x2_shl);
        e.k32(53);
        e.vop(cm.S.i64x2_shr_u);
    }
    e.vop(cm.S.i64x2_add);
    k64x2(e, 1076);
    e.vop(cm.S.i64x2_lt_s);
    isZeroMask(e, n, true);
    isZeroMask(e, m, true);
    e.vop(v128_or);
    e.vop(cm.S.v128_andnot);
    e.vop(v128_or);
    if (!both) {
        k128(e, ~@as(u64, 0), 0);
        e.vop(v128_and);
    }
    e.vop(v128_any_true);
    e.op(W.i32_eqz);
}

fn emitFpSingle(e: *Emit, v: V, at: At) void {
'''),
        ('''        e.open(W.@"if", W.i32_t);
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
''', '''        const factors: []const u32 = switch (v.x) {
            2 => &.{ a_loc, b_loc },
            3 => &.{a_loc},
            else => &.{},
        };
        noFlagButIxc(e, r_loc, factors, dbl, lq + 3);
        e.op(W.i32_and);
        e.hintIf(W.void_t, true);
'''),
        ('''        e.open(W.@"if", W.i32_t);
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
''', '''        noFlagButIxc(e, r_loc, &.{ n_loc, m_loc }, dbl, lq + 4);
        e.op(W.i32_and);
        e.hintIf(W.void_t, true);
'''),
        ('''        // Double FMLA/FMLS with IXC == 0: keep exact zero-addend/pow2 check, else slow path.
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
''', '''        fmaExact(e, n_loc, m_loc, d_loc, r_loc, v.x == 1, true);
'''),
    ])

if flags['FP_INF']:
    edit('src/a64/jit/vec.zig', [
        ('''fn emitFpCvtl(e: *Emit, v: V, at: At) void {
    if (v.size == 2) {
        h4ToF32x4(e, v.n, v.q, lq, lq + 4, lq + 5);
        e.open(W.@"if", W.void_t);
        e.get(lq);
        cm.setV(e, v.d);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        return;
    }''', '''fn emitFpCvtl(e: *Emit, v: V, at: At) void {
    if (v.size == 2) {
        h4ToF32x4(e, v.n, v.q, lq, lq + 4, lq + 5);
        e.open(W.@"if", W.void_t);
        e.get(lq);
        cm.setV(e, v.d);
        e.op(W.@"else");
        // Cold +-Inf / quiet-NaN path (iconservicesagent distance-field FCVTL .4s,.4h):
        // when FPCR.(AHP|DN)==0 and no lane is sNaN (0x7c01..0x7dff), widen +-Inf and qNaN
        // bit-exactly with zero FPSR flags while preserving finite lanes already in lq.
        const ahp_dn: i32 = @bitCast(@as(u32, c.FPCR_AHP | c.FPCR_DN));
        e.get(jc.l_x);
        e.addr();
        e.mem(W.i32_load, 2, fpcr_off);
        e.k32(ahp_dn);
        e.op(W.i32_and);
        e.op(W.i32_eqz);
        e.get(lq + 4);
        k32x4(e, 0x7fff);
        e.vop(v128_and);
        e.tee(lq + 5); // abs16
        k32x4(e, 0x7c01);
        vop(e, op_sub[2]);
        k32x4(e, 0x01ff);
        e.vop(cm.S.i32x4_lt_u);
        e.vop(v128_any_true);
        e.op(W.i32_eqz);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        // special_val = ((t_ext & 0x8000) << 16) | 0x7f80_0000 | ((t_ext & 0x3ff) << 13)
        e.get(lq + 4);
        k32x4(e, 0x8000);
        e.vop(v128_and);
        e.k32(16);
        vop(e, op_shl[2]);
        k32x4(e, 0x7f80_0000);
        e.vop(v128_or);
        e.get(lq + 4);
        k32x4(e, 0x3ff);
        e.vop(v128_and);
        e.k32(13);
        vop(e, op_shl[2]);
        e.vop(v128_or);
        e.get(lq);
        k32x4(e, 0x7bff);
        e.get(lq + 5);
        e.vop(cm.S.i32x4_lt_u); // abs16 >= 0x7c00 (Inf or qNaN)
        e.vop(v128_bitselect);
        cm.setV(e, v.d);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        e.close();
        return;
    }'''),
        ('''fn emitFpBin(e: *Emit, v: V, at: At) void {''', '''/// Cold +-Inf / quiet-NaN fast path for single-precision FADD/FSUB/FMUL/FADDP(scalar):
/// runs only after the finite path rejects. Bit-exact with zero FPSR flags when
/// FPCR.(RMode|FZ|DN)==0, no operand lane is sNaN, and every lane is either
/// (Inf from an Inf operand — ruling out finite overflow, 0*Inf and Inf-Inf),
/// a qNaN propagating a over b, or (when FPSR.IXC is already sticky) a safe finite lane.
fn emitFpBinInfQnanOrSlow(e: *Emit, v: V, at: At, a_loc: u32, b_loc: u32, r_loc: u32) void {
    if (v.k != .fp_bin or v.size != 2 or v.x > 2) {
        vecFpSlow(e, v, at);
        return;
    }
    const mode_fz_dn: i32 = @bitCast(@as(u32, (3 << c.FPCR_RMODE_SHIFT) | c.FPCR_FZ | c.FPCR_DN));
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpcr_off);
    e.k32(mode_fz_dn);
    e.op(W.i32_and);
    e.op(W.i32_eqz);
    // abs_a, abs_b, abs_r in lq+3..5; no sNaN in a or b.
    e.get(a_loc);
    k32x4(e, 0x7fff_ffff);
    e.vop(v128_and);
    e.tee(lq + 3);
    k32x4(e, 0x7f80_0001);
    vop(e, op_sub[2]);
    k32x4(e, 0x003f_ffff);
    e.vop(cm.S.i32x4_lt_u);
    e.get(b_loc);
    k32x4(e, 0x7fff_ffff);
    e.vop(v128_and);
    e.tee(lq + 4);
    k32x4(e, 0x7f80_0001);
    vop(e, op_sub[2]);
    k32x4(e, 0x003f_ffff);
    e.vop(cm.S.i32x4_lt_u);
    e.vop(v128_or);
    e.vop(v128_any_true);
    e.op(W.i32_eqz);
    e.op(W.i32_and);
    // qnan_a in lq+6, qnan_b in lq+7
    k32x4(e, 0x7fbf_ffff);
    e.get(lq + 3);
    e.vop(cm.S.i32x4_lt_u);
    e.tee(lq + 6);
    k32x4(e, 0x7fbf_ffff);
    e.get(lq + 4);
    e.vop(cm.S.i32x4_lt_u);
    e.tee(lq + 7);
    e.vop(v128_or); // lane_qnan
    // lane_inf = (abs_r == Inf) & ((abs_a == Inf) | (abs_b == Inf))
    e.get(r_loc);
    k32x4(e, 0x7fff_ffff);
    e.vop(v128_and);
    e.tee(lq + 5);
    k32x4(e, 0x7f80_0000);
    e.vop(cm.S.i32x4_eq);
    e.get(lq + 3);
    k32x4(e, 0x7f80_0000);
    e.vop(cm.S.i32x4_eq);
    e.get(lq + 4);
    k32x4(e, 0x7f80_0000);
    e.vop(cm.S.i32x4_eq);
    e.vop(v128_or);
    e.vop(v128_and);
    e.vop(v128_or); // lane_special = lane_qnan | lane_inf
    // Safe finite lanes require FPSR.IXC already sticky; inactive high lanes (Q=0)
    // hold normOp's exact 4.0/1.0 and never raise flags.
    ixcSet(e);
    e.open(W.@"if", 0x7b);
    e.get(lq + 5);
    k32x4(e, 0x7f80_0000);
    e.vop(cm.S.i32x4_lt_u);
    if (v.x == 2) {
        k32x4(e, 0x00ff_ffff);
        e.get(lq + 5);
        e.vop(cm.S.i32x4_lt_u);
        e.get(lq + 3);
        k32x4(e, 0);
        e.vop(cm.S.i32x4_eq);
        e.vop(v128_or);
        e.get(lq + 4);
        k32x4(e, 0);
        e.vop(cm.S.i32x4_eq);
        e.vop(v128_or);
        e.vop(v128_and);
    }
    e.op(W.@"else");
    if (!v.q and !isSc(v)) k128(e, 0, ~@as(u64, 0)) else k128(e, 0, 0);
    e.close();
    e.vop(v128_or);
    e.vop(cm.S.i32x4_all_true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    // res = bitselect(a, bitselect(b, r, qnan_b), qnan_a)
    e.get(a_loc);
    e.get(b_loc);
    e.get(r_loc);
    e.get(lq + 7);
    e.vop(v128_bitselect);
    e.get(lq + 6);
    e.vop(v128_bitselect);
    setFpRes(e, v);
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}

fn emitFpBin(e: *Emit, v: V, at: At) void {'''),
        ('''    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
    if (e.use != null and e.use.?.uses_fp) e.close();
}

fn emitFpSqrt(e: *Emit, v: V, at: At) void {''', '''    e.op(W.@"else");
    emitFpBinInfQnanOrSlow(e, v, at, a_loc, b_loc, r_loc);
    e.close();
    if (e.use != null and e.use.?.uses_fp) e.close();
}

fn emitFpSqrt(e: *Emit, v: V, at: At) void {'''),
    ])

if any(flags.values()):
    # zig test runs the test file at the tree's root, zig build test its copy in the source.
    name = 'kw-v29-objc-fp-test.zig'
    source = (Path(__file__).resolve().parent / name).read_text()
    (tree / name).write_text(source)
    (tree / 'src/a64/jit' / name).write_text(source.replace('@import("src/', '@import("../../'))
    # Its machines, functions and objects.
    leaf = tree / 'src/a64/jit/kw-v27-leaf-test.zig'
    helpers = re.sub(r'(?ms)^const (Pair|World) = struct \{\n.*?^\};$', lambda m: re.sub('(?m)^(    |)(const|fn) ', r'\1pub \2 ', m[0]), leaf.read_text())
    leaf.write_text(re.sub(r'(?m)^(const (home|leaf|heap|send_at|retain_at|release_at|method) =|fn (objcCode|blockAt|hot|bl|b)\()', r'pub \1', helpers))
    with (tree / 'src/a64/jit/tests.zig').open('a') as f:
        f.write(f'''
comptime {{
    _ = @import("{name}").Integration();
}}
''')

print('Applied kw-v29-objc-fp (' + ', '.join(f'{name.lower()}={int(on)}' for name, on in flags.items()) + f') to {tree}')
