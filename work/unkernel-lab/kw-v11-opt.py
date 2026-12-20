# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v11 ARM64 JIT optimizations layered cleanly on top of kw-v10-opt:
1. Same-Base Contiguous Range D-TLB Coalescing (KW_V11_SP_BATCH=1, mem.zig + common.zig):
   - Scans consecutive same-base, same-direction fixed-offset memory ops
     (including ARM64 function prologues/epilogues, struct copies, unrolled
     LDP/STP Q loops, and trailing post-indexed writebacks like `ldp x28,x27,[sp],#96`).
   - Emits ONE single-page D-TLB check (tlbFast) over [base + min_off .. base + max_end)
     (capped at <=1024 B span) before op k, saving the verified host base pointer in
     l_bhost; every subsequent op in the batch emits straight-line Wasm load/store
     with constant memarg offset (delta = off_j - min_off) and ZERO extra TLB checks,
     branches, or handBack paths.
   - 100% fault- and SMC-precise: any page cross, u64 wrap, unmapped page, or write to
     decoded code (code_flag) triggers handBack BEFORE op k mutates any state, letting
     the reference interpreter step op k, k+1, ... individually.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v10-opt.py', str(target)], check=True)

OPT_SP_BATCH = os.environ.get('KW_V11_SP_BATCH', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


if OPT_SP_BATCH:
    # 1. common.zig: add l_bhost (n_mem: 5 -> 6)
    edit('src/a64/jit/common.zig', [
        ('''pub const l_mem: u32 = 33;
pub const n_mem = 5;
const l_xbase: u32 = 38;
const l_tpidr: u32 = 70;
pub const l_vtmp: u32 = 71;
pub const l_u: u32 = 72;''',
         '''pub const l_mem: u32 = 33;
pub const n_mem = 6;
const l_xbase: u32 = 39;
const l_tpidr: u32 = 71;
pub const l_vtmp: u32 = 72;
pub const l_u: u32 = 73;'''),
    ])

    # 2. mem.zig: range-coalesced D-TLB batching for consecutive same-base ops
    edit('src/a64/jit/mem.zig', [
        ('''    /// Last op index in this member that performs a mem-family read / write
    /// (avoids saving cache locals on single-access members).
    last_r: i32 = -1,
    last_w: i32 = -1,
};

/// The host address of a pair or Q access (i64), kept for its other parts.
const l_host: u32 = cm.l_mem;
const l_rvpn: u32 = cm.l_mem + 1;
const l_radd: u32 = cm.l_mem + 2;
const l_wvpn: u32 = cm.l_mem + 3;
const l_wadd: u32 = cm.l_mem + 4;''',
         '''    /// Last op index in this member that performs a mem-family read / write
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
const l_bhost: u32 = cm.l_mem + 5;

const FixedAccess = struct {
    base: u8,
    write: bool,
    off: i64,
    size: u64,
    writes_base: bool,
};

fn fixedAccess(o: Op) ?FixedAccess {
    if (o.b >= 32) return null; // skip XZR literals
    const sz = width(o.h);
    return switch (o.h) {
        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i => .{
            .base = o.b, .write = false, .off = @bitCast(o.imm), .size = sz,
            .writes_base = o.a == o.b,
        },
        .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w => if (o.f == 0) .{
            .base = o.b, .write = false, .off = 0, .size = sz, .writes_base = true,
        } else null,
        .str8_i, .str16_i, .str32_i, .str64_i => .{
            .base = o.b, .write = true, .off = @bitCast(o.imm), .size = sz, .writes_base = false,
        },
        .str8_w, .str16_w, .str32_w, .str64_w => if (o.f == 0) .{
            .base = o.b, .write = true, .off = 0, .size = sz, .writes_base = true,
        } else null,
        .ldp32, .ldp64 => .{
            .base = o.b, .write = false, .off = @bitCast(o.imm), .size = 2 * sz,
            .writes_base = o.a == o.b or o.c == o.b,
        },
        .ldp32_w, .ldp64_w => if (o.e == 0) .{
            .base = o.b, .write = false, .off = 0, .size = 2 * sz, .writes_base = true,
        } else null,
        .stp32, .stp64 => .{
            .base = o.b, .write = true, .off = @bitCast(o.imm), .size = 2 * sz, .writes_base = false,
        },
        .stp32_w, .stp64_w => if (o.e == 0) .{
            .base = o.b, .write = true, .off = 0, .size = 2 * sz, .writes_base = true,
        } else null,
        .ldr_v => if (o.e == 0) .{
            .base = o.b, .write = false, .off = @bitCast(o.imm), .size = @as(u64, 1) << @intCast(o.d),
            .writes_base = false,
        } else if (o.e == 1 and o.f == 0) .{
            .base = o.b, .write = false, .off = 0, .size = @as(u64, 1) << @intCast(o.d),
            .writes_base = true,
        } else null,
        .ldr_q_i => .{ .base = o.b, .write = false, .off = @bitCast(o.imm), .size = 16, .writes_base = false },
        .ldr_q_w => if (o.f == 0) .{ .base = o.b, .write = false, .off = 0, .size = 16, .writes_base = true } else null,
        .str_q_i => .{ .base = o.b, .write = true, .off = @bitCast(o.imm), .size = 16, .writes_base = false },
        .str_q_w => if (o.f == 0) .{ .base = o.b, .write = true, .off = 0, .size = 16, .writes_base = true } else null,
        .ldp_q => .{ .base = o.b, .write = false, .off = @bitCast(o.imm), .size = 32, .writes_base = false },
        .ldp_q_w => if (o.e == 0) .{ .base = o.b, .write = false, .off = 0, .size = 32, .writes_base = true } else null,
        .stp_q => .{ .base = o.b, .write = true, .off = @bitCast(o.imm), .size = 32, .writes_base = false },
        .stp_q_w => if (o.e == 0) .{ .base = o.b, .write = true, .off = 0, .size = 32, .writes_base = true } else null,
        else => null,
    };
}

/// Resolve a fixed-offset (or trailing post-index) memory op, coalescing consecutive
/// same-base same-direction accesses into one single-page tlbFast check.
/// Leaves the base host address on the Wasm stack and returns the constant memarg offset.
fn resolveFixed(e: *Emit, o: Op, at: At, write: bool, size: u64) u64 {
    if (e.x.mem.batch_active and at.k <= e.x.mem.batch_end) {
        const fa = fixedAccess(o).?;
        const delta: u64 = @intCast(fa.off - e.x.mem.batch_min);
        e.get(l_bhost);
        e.addr();
        if (at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
        return delta;
    }
    if (fixedAccess(o)) |f0| {
        if (!f0.writes_base and f0.off >= -4096 and f0.off <= 65536 and at.k + 1 < e.x.member.len) {
            var min_off: i64 = f0.off;
            var max_end: i64 = f0.off + @as(i64, @intCast(f0.size));
            var end_k: usize = at.k;
            var j: usize = at.k + 1;
            while (j < e.x.member.len) : (j += 1) {
                const fj = fixedAccess(e.x.member[j]) orelse break;
                if (fj.base != f0.base or fj.write != f0.write) break;
                if (fj.off < -4096 or fj.off > 65536) break;
                const nmin = @min(min_off, fj.off);
                const nmax = @max(max_end, fj.off + @as(i64, @intCast(fj.size)));
                if (nmax - nmin > 1024) break;
                min_off = nmin;
                max_end = nmax;
                end_k = j;
                if (fj.writes_base) break;
            }
            if (end_k > at.k) {
                const span: u64 = @intCast(max_end - min_off);
                vaImm(e, f0.base, @bitCast(min_off));
                tlbFast(e, at, write, span);
                if (e.mem32) e.op(W.i64_ext_u);
                e.tee(l_bhost);
                e.addr();
                e.x.mem.batch_active = true;
                e.x.mem.batch_min = min_off;
                e.x.mem.batch_end = end_k;
                return @intCast(f0.off - min_off);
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
    tlbFast(e, at, write, size);
    return 0;
}'''),
        ('''pub fn invalidate(e: *Emit) void {
    e.x.mem.r_valid = false;
    e.x.mem.w_valid = false;
}''',
         '''pub fn invalidate(e: *Emit) void {
    e.x.mem.r_valid = false;
    e.x.mem.w_valid = false;
    e.x.mem.batch_active = false;
}'''),
        ('''        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i, .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w, .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => {
            const wb = switch (o.h) {
                .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w => true,
                else => false,
            };
            switch (o.h) {
                .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => vaReg(e, o.b, o.c, o.e, o.f, o.imm),
                else => if (wb) vaIndex(e, o, o.f) else vaImm(e, o.b, o.imm),
            }
            tlbFast(e, at, false, size);
            const signed = o.d != 0;
            e.mem(loadOp(size, signed), 0, 0);
            if (signed and o.g & 1 != 0) {
                e.k64(0xffff_ffff);
                e.op(W.i64_and);
            }
            // Writeback, then Rt: with Rt == Rn the loaded value stays.
            if (wb and o.a != o.b) writeback(e, o);
            cm.set(e, o.a);
        },
        .str8_i, .str16_i, .str32_i, .str64_i, .str8_w, .str16_w, .str32_w, .str64_w, .str8_r, .str16_r, .str32_r, .str64_r => {
            const wb = switch (o.h) {
                .str8_w, .str16_w, .str32_w, .str64_w => true,
                else => false,
            };
            switch (o.h) {
                .str8_r, .str16_r, .str32_r, .str64_r => vaReg(e, o.b, o.c, o.e, o.f, o.imm),
                else => if (wb) vaIndex(e, o, o.f) else vaImm(e, o.b, o.imm),
            }
            tlbFast(e, at, true, size);
            cm.get(e, o.a);
            e.mem(storeOp(size), 0, 0);
            if (wb) writeback(e, o);
        },
        .ldp32, .ldp64, .ldp32_w, .ldp64_w => {
            const wb = o.h == .ldp32_w or o.h == .ldp64_w;
            if (wb) vaIndex(e, o, o.e) else vaImm(e, o.b, o.imm);
            tlbFast(e, at, false, 2 * size);
            keepHost(e);
            const signed = o.d != 0; // LDPSW
            e.mem(loadOp(size, signed), 0, 0);
            cm.set(e, o.a);
            host(e);
            e.mem(loadOp(size, signed), 0, size);
            cm.set(e, o.c); // after Rt: Rt2 wins when they are equal
            if (wb and o.b != o.a and o.b != o.c) writeback(e, o);
        },
        .stp32, .stp64, .stp32_w, .stp64_w => {
            const wb = o.h == .stp32_w or o.h == .stp64_w;
            if (wb) vaIndex(e, o, o.e) else vaImm(e, o.b, o.imm);
            tlbFast(e, at, true, 2 * size);
            if (o.a == ops.zr and o.c == ops.zr and size == 8 and e.simd) {
                // Coalesce STP XZR, XZR into one 128-bit v128.store(0) without l_host.
                e.vop(cm.S.v128_const);
                e.ops(&([_]u8{0} ** 16));
                vmem(e, cm.S.v128_store, 0);
            } else if (o.a == ops.zr and o.c == ops.zr and size == 4) {
                // Coalesce STP WZR, WZR into one 64-bit i64.store(0) without l_host.
                e.k64(0);
                e.mem(W.i64_store, 0, 0);
            } else {
                keepHost(e);
                cm.get(e, o.a);
                e.mem(storeOp(size), 0, 0);
                host(e);
                cm.get(e, o.c);
                e.mem(storeOp(size), 0, size);
            }
            if (wb) writeback(e, o);
        },
        .ldr_v => {
            const n: u64 = @as(u64, 1) << @intCast(o.d);
            switch (o.e) {
                0 => vaImm(e, o.b, o.imm),
                1 => vaIndex(e, o, o.f),
                else => vaReg(e, o.b, o.c, o.f, o.g, o.imm),
            }
            tlbFast(e, at, false, n);
            e.mem(loadOp(n, false), 0, 0);
            if (o.e == 1) writeback(e, o); // the base is an X register
            cm.setScalar(e, o.a);
        },
        .ldr_q_i, .ldr_q_w, .ldr_q_r => {
            switch (o.h) {
                .ldr_q_i => vaImm(e, o.b, o.imm),
                .ldr_q_w => vaIndex(e, o, o.f),
                else => vaReg(e, o.b, o.c, o.e, o.f, o.imm),
            }
            tlbFast(e, at, false, 16);
            if (e.simd) {
                vmem(e, cm.S.v128_load, 0);
                cm.setV(e, vreg(o.a));
            } else {
                keepHost(e);
                e.mem(W.i64_load, 0, 0);
                cm.set(e, o.a);
                host(e);
                e.mem(W.i64_load, 0, 8);
                cm.set(e, o.a + 1);
            }
            if (o.h == .ldr_q_w) writeback(e, o);
        },
        .str_q_i, .str_q_w, .str_q_r => {
            switch (o.h) {
                .str_q_i => vaImm(e, o.b, o.imm),
                .str_q_w => vaIndex(e, o, o.f),
                else => vaReg(e, o.b, o.c, o.e, o.f, o.imm),
            }
            tlbFast(e, at, true, 16);
            if (e.simd) {
                cm.getV(e, vreg(o.a));
                vmem(e, cm.S.v128_store, 0);
            } else {
                keepHost(e);
                cm.get(e, o.a);
                e.mem(W.i64_store, 0, 0);
                host(e);
                cm.get(e, o.a + 1);
                e.mem(W.i64_store, 0, 8);
            }
            if (o.h == .str_q_w) writeback(e, o);
        },
        .ldp_q, .ldp_q_w => {
            if (o.h == .ldp_q_w) vaIndex(e, o, o.e) else vaImm(e, o.b, o.imm);
            tlbFast(e, at, false, 32);
            keepHost(e);
            if (e.simd) {
                // Rt, then Rt2: Rt2 wins when they are equal.
                vmem(e, cm.S.v128_load, 0);
                cm.setV(e, vreg(o.a));
                host(e);
                vmem(e, cm.S.v128_load, 16);
                cm.setV(e, vreg(o.c));
            } else {
                e.mem(W.i64_load, 0, 0);
                cm.set(e, o.a);
                // Rt's halves, then Rt2's: Rt2 wins when they are equal.
                const rest = [3]struct { u64, u8 }{ .{ 8, o.a + 1 }, .{ 16, o.c }, .{ 24, o.c + 1 } };
                for (rest) |p| {
                    host(e);
                    e.mem(W.i64_load, 0, p[0]);
                    cm.set(e, p[1]);
                }
            }
            if (o.h == .ldp_q_w) writeback(e, o);
        },
        .stp_q, .stp_q_w => {
            if (o.h == .stp_q_w) vaIndex(e, o, o.e) else vaImm(e, o.b, o.imm);
            tlbFast(e, at, true, 32);
            keepHost(e);
            if (e.simd) {
                cm.getV(e, vreg(o.a));
                vmem(e, cm.S.v128_store, 0);
                host(e);
                cm.getV(e, vreg(o.c));
                vmem(e, cm.S.v128_store, 16);
            } else {
                cm.get(e, o.a);
                e.mem(W.i64_store, 0, 0);
                const rest = [3]struct { u64, u8 }{ .{ 8, o.a + 1 }, .{ 16, o.c }, .{ 24, o.c + 1 } };
                for (rest) |p| {
                    host(e);
                    cm.get(e, p[1]);
                    e.mem(W.i64_store, 0, p[0]);
                }
            }
            if (o.h == .stp_q_w) writeback(e, o);
        },''',
         '''        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i, .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w, .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => {
            const wb = switch (o.h) {
                .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w => true,
                else => false,
            };
            const off: u64 = switch (o.h) {
                .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => blk: {
                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFast(e, at, false, size);
                    break :blk 0;
                },
                else => if (wb and o.f != 0) blk: {
                    vaIndex(e, o, o.f);
                    tlbFast(e, at, false, size);
                    break :blk 0;
                } else resolveFixed(e, o, at, false, size),
            };
            const signed = o.d != 0;
            e.mem(loadOp(size, signed), 0, off);
            if (signed and o.g & 1 != 0) {
                e.k64(0xffff_ffff);
                e.op(W.i64_and);
            }
            // Writeback, then Rt: with Rt == Rn the loaded value stays.
            if (wb and o.a != o.b) writeback(e, o);
            cm.set(e, o.a);
        },
        .str8_i, .str16_i, .str32_i, .str64_i, .str8_w, .str16_w, .str32_w, .str64_w, .str8_r, .str16_r, .str32_r, .str64_r => {
            const wb = switch (o.h) {
                .str8_w, .str16_w, .str32_w, .str64_w => true,
                else => false,
            };
            const off: u64 = switch (o.h) {
                .str8_r, .str16_r, .str32_r, .str64_r => blk: {
                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFast(e, at, true, size);
                    break :blk 0;
                },
                else => if (wb and o.f != 0) blk: {
                    vaIndex(e, o, o.f);
                    tlbFast(e, at, true, size);
                    break :blk 0;
                } else resolveFixed(e, o, at, true, size),
            };
            cm.get(e, o.a);
            e.mem(storeOp(size), 0, off);
            if (wb) writeback(e, o);
        },
        .ldp32, .ldp64, .ldp32_w, .ldp64_w => {
            const wb = o.h == .ldp32_w or o.h == .ldp64_w;
            const off: u64 = if (wb and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFast(e, at, false, 2 * size);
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
                tlbFast(e, at, true, 2 * size);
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
        },
        .ldr_v => {
            const n: u64 = @as(u64, 1) << @intCast(o.d);
            const off: u64 = if (o.e == 0 or (o.e == 1 and o.f == 0))
                resolveFixed(e, o, at, false, n)
            else blk: {
                if (o.e == 1) vaIndex(e, o, o.f) else vaReg(e, o.b, o.c, o.f, o.g, o.imm);
                tlbFast(e, at, false, n);
                break :blk 0;
            };
            e.mem(loadOp(n, false), 0, off);
            if (o.e == 1) writeback(e, o); // the base is an X register
            cm.setScalar(e, o.a);
        },
        .ldr_q_i, .ldr_q_w, .ldr_q_r => {
            const off: u64 = switch (o.h) {
                .ldr_q_i => resolveFixed(e, o, at, false, 16),
                .ldr_q_w => if (o.f == 0) resolveFixed(e, o, at, false, 16) else blk: {
                    vaIndex(e, o, o.f);
                    tlbFast(e, at, false, 16);
                    break :blk 0;
                },
                else => blk: {
                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFast(e, at, false, 16);
                    break :blk 0;
                },
            };
            if (e.simd) {
                vmem(e, cm.S.v128_load, off);
                cm.setV(e, vreg(o.a));
            } else {
                keepHost(e);
                e.mem(W.i64_load, 0, off);
                cm.set(e, o.a);
                host(e);
                e.mem(W.i64_load, 0, off + 8);
                cm.set(e, o.a + 1);
            }
            if (o.h == .ldr_q_w) writeback(e, o);
        },
        .str_q_i, .str_q_w, .str_q_r => {
            const off: u64 = switch (o.h) {
                .str_q_i => resolveFixed(e, o, at, true, 16),
                .str_q_w => if (o.f == 0) resolveFixed(e, o, at, true, 16) else blk: {
                    vaIndex(e, o, o.f);
                    tlbFast(e, at, true, 16);
                    break :blk 0;
                },
                else => blk: {
                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFast(e, at, true, 16);
                    break :blk 0;
                },
            };
            if (e.simd) {
                cm.getV(e, vreg(o.a));
                vmem(e, cm.S.v128_store, off);
            } else {
                keepHost(e);
                cm.get(e, o.a);
                e.mem(W.i64_store, 0, off);
                host(e);
                cm.get(e, o.a + 1);
                e.mem(W.i64_store, 0, off + 8);
            }
            if (o.h == .str_q_w) writeback(e, o);
        },
        .ldp_q, .ldp_q_w => {
            const off: u64 = if (o.h == .ldp_q_w and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFast(e, at, false, 32);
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
                tlbFast(e, at, true, 32);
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
        },'''),
    ])


# Append v11 JIT unit + lockstep tests (prologue/epilogue batching, page straddle, SMC, Q-pairs)
test_file = Path('kw-v11-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v11-opt (sp_batch={OPT_SP_BATCH}) to {target}')
