# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v5 ARM64 JIT optimizations layered cleanly on top of kw-v4-chain:
1. Per-member Read & Write single-page D-TLB caching (l_rvpn/l_radd, l_wvpn/l_wadd)
   + coalesced zero-stores (STP XZR, XZR -> v128.store(0), STP WZR, WZR -> i64.store(0)).
2. Expanded dead-flag (NZCV) elimination across non-leaving inline gen, crc, and integer/crypto vec ops.
3. Cross-page hot leaf-callee absorption into caller regions + BLRAA/BLRAB return-site targets.
4. Inline scalar FP16 conversions (FCVT S/D <-> H) and FP16 arithmetic (FADD/FSUB/FMUL/FDIV/FNMUL H).
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v4-chain.py', str(target)], check=True)

OPT_DTLB = os.environ.get('KW_V5_DTLB', '1') == '1'
OPT_NZCV = os.environ.get('KW_V5_NZCV', '1') == '1'
OPT_LEAF = os.environ.get('KW_V5_LEAF', '1') == '1'
OPT_FP16 = os.environ.get('KW_V5_FP16', '1') == '1'

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# ---------------------------------------------------------------------------
# 1. D-TLB single-page caching (R & W) + coalesced zero-stores
# ---------------------------------------------------------------------------
if OPT_DTLB:
    # 1a. common.zig: expand l_mem from 4 to 5 locals (l_host, l_rvpn, l_radd, l_wvpn, l_wadd)
    edit('src/a64/jit/common.zig', [
        ('''pub const l_mem: u32 = 33;
pub const n_mem = 4;
const l_xbase: u32 = 37;
const l_tpidr: u32 = 69;
pub const l_vtmp: u32 = 70;
pub const l_u: u32 = 71;''',
         '''pub const l_mem: u32 = 33;
pub const n_mem = 5;
const l_xbase: u32 = 38;
const l_tpidr: u32 = 70;
pub const l_vtmp: u32 = 71;
pub const l_u: u32 = 72;'''),
    ])

    # 1b. jitcore.zig: add tlbCheckRaw (leaves i64 host on stack, optionally saves vpn & add)
    edit('src/emu/jitcore.zig', [
        ('''            pub fn tlbCheck(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64) void {
                e.get(l_cpu);
                e.get(I.l_va);
                e.k64(8);
                e.op(W.i64_shr_u);
                e.k64(dtlb_mask);
                e.op(W.i64_and);
                e.op(W.i64_add);
                e.tee(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off); // tag
                e.get(I.l_va);
                if (size > 1) {
                    e.k64(size - 1);
                    e.op(W.i64_add);
                }
                e.k64(12);
                e.op(W.i64_shr_u);
                e.op(W.i64_ne);
                e.open(W.@"if", W.void_t);
                e.handBack(k, pc);
                e.close();
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off + 8); // add
                e.get(I.l_va);
                e.op(W.i64_add);
                e.addr();
            }''',
         '''            /// Raw data-TLB lookup: leaves i64 host address on the stack (before e.addr()),
            /// optionally caching (vpn, add) into (save_vpn, save_add) after the check passes.
            pub fn tlbCheckRaw(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64, save_vpn: ?u32, save_add: ?u32) void {
                e.get(l_cpu);
                e.get(I.l_va);
                e.k64(8);
                e.op(W.i64_shr_u);
                e.k64(dtlb_mask);
                e.op(W.i64_and);
                e.op(W.i64_add);
                e.tee(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off); // tag
                e.get(I.l_va);
                if (size > 1) {
                    e.k64(size - 1);
                    e.op(W.i64_add);
                }
                e.k64(12);
                e.op(W.i64_shr_u);
                e.op(W.i64_ne);
                e.open(W.@"if", W.void_t);
                e.handBack(k, pc);
                e.close();
                if (save_vpn) |lv| {
                    e.get(I.l_va);
                    e.k64(12);
                    e.op(W.i64_shr_u);
                    e.set(lv);
                }
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off + 8); // add
                if (save_add) |la| e.tee(la);
                e.get(I.l_va);
                e.op(W.i64_add);
            }

            pub fn tlbCheck(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64) void {
                e.tlbCheckRaw(k, pc, tlb_off, size, null, null);
                e.addr();
            }'''),
    ])

    # 1c. mem.zig: per-member R/W single-page VPN cache + coalesced zero-stores
    edit('src/a64/jit/mem.zig', [
        ('''/// This family's part of the module's emission state (`e.x.mem`).
pub const Ext = struct {};

/// The host address of a pair or Q access (i64), kept for its other parts.
const l_host: u32 = cm.l_mem;''',
         '''/// This family's part of the module's emission state (`e.x.mem`).
pub const Ext = struct {
    /// Whether (l_rvpn, l_radd) / (l_wvpn, l_wadd) hold a validated page translation
    /// for straight-line reuse within the current member.
    r_valid: bool = false,
    w_valid: bool = false,
    /// Last op index in this member that performs a mem-family read / write
    /// (avoids saving cache locals on single-access members).
    last_r: i32 = -1,
    last_w: i32 = -1,
};

/// The host address of a pair or Q access (i64), kept for its other parts.
const l_host: u32 = cm.l_mem;
const l_rvpn: u32 = cm.l_mem + 1;
const l_radd: u32 = cm.l_mem + 2;
const l_wvpn: u32 = cm.l_mem + 3;
const l_wadd: u32 = cm.l_mem + 4;

fn isMemRead(h: H) bool {
    return switch (h) {
        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i, .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w,
        .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r, .ldp32, .ldp64, .ldp32_w, .ldp64_w,
        .ldr_v, .ldr_q_i, .ldr_q_w, .ldr_q_r, .ldp_q, .ldp_q_w => true,
        else => false,
    };
}

fn isMemWrite(h: H) bool {
    return switch (h) {
        .str8_i, .str16_i, .str32_i, .str64_i, .str8_w, .str16_w, .str32_w, .str64_w,
        .str8_r, .str16_r, .str32_r, .str64_r, .stp32, .stp64, .stp32_w, .stp64_w,
        .str_q_i, .str_q_w, .str_q_r, .stp_q, .stp_q_w => true,
        else => false,
    };
}

/// Cached single-page data-TLB lookup for `size` bytes at cm.l_va:
/// - On first access of a multi-access member: checks TLB and caches (vpn, add).
/// - On subsequent accesses: checks `(l_va >> 12) == l_vpn && (l_va & 4095) <= 4096 - size`
///   with 0 memory loads; on page change / straddle falls back to exact tlbCheckRaw.
fn tlbFast(e: *Emit, at: At, write: bool, size: u64) void {
    const tlb_off: u64 = if (write) jc.tlb_w_off else jc.tlb_r_off;
    const lv = if (write) l_wvpn else l_rvpn;
    const la = if (write) l_wadd else l_radd;
    const valid = if (write) e.x.mem.w_valid else e.x.mem.r_valid;
    const last_k = if (write) e.x.mem.last_w else e.x.mem.last_r;
    const more = @as(i32, @intCast(at.k)) < last_k;

    if (!valid) {
        if (more) {
            e.tlbCheckRaw(at.k, at.pc, tlb_off, size, lv, la);
            e.addr();
            if (write) e.x.mem.w_valid = true else e.x.mem.r_valid = true;
        } else {
            e.tlbCheck(at.k, at.pc, tlb_off, size);
        }
        return;
    }

    // Fast path: check page number and single-page containment (rules out both straddle and u64 wrap).
    e.get(cm.l_va);
    e.k64(12);
    e.op(W.i64_shr_u);
    e.get(lv);
    e.op(W.i64_eq);
    if (size > 1) {
        e.get(cm.l_va);
        e.k64(4095);
        e.op(W.i64_and);
        e.k64(4096 - size);
        e.op(W.i64_le_u);
        e.op(W.i32_and);
    }
    e.open(W.@"if", W.i64_t);
    e.get(cm.l_va);
    e.get(la);
    e.op(W.i64_add);
    e.op(W.@"else");
    e.tlbCheckRaw(at.k, at.pc, tlb_off, size, if (more) lv else null, if (more) la else null);
    e.close();
    e.addr();
}

pub fn invalidate(e: *Emit) void {
    e.x.mem.r_valid = false;
    e.x.mem.w_valid = false;
}'''),
        ('''    const r_off = jc.tlb_r_off;
    const w_off = jc.tlb_w_off;
    const size = width(o.h);''',
         '''    const size = width(o.h);'''),
        ('            e.tlbCheck(at.k, at.pc, r_off, size);',
         '            tlbFast(e, at, false, size);'),
        ('            e.tlbCheck(at.k, at.pc, w_off, size);',
         '            tlbFast(e, at, true, size);'),
        ('            e.tlbCheck(at.k, at.pc, r_off, 2 * size);',
         '            tlbFast(e, at, false, 2 * size);'),
        ('''        .stp32, .stp64, .stp32_w, .stp64_w => {
            const wb = o.h == .stp32_w or o.h == .stp64_w;
            if (wb) vaIndex(e, o, o.e) else vaImm(e, o.b, o.imm);
            e.tlbCheck(at.k, at.pc, w_off, 2 * size);
            keepHost(e);
            cm.get(e, o.a);
            e.mem(storeOp(size), 0, 0);
            host(e);
            cm.get(e, o.c);
            e.mem(storeOp(size), 0, size);
            if (wb) writeback(e, o);
        },''',
         '''        .stp32, .stp64, .stp32_w, .stp64_w => {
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
        },'''),
        ('            e.tlbCheck(at.k, at.pc, r_off, n);',
         '            tlbFast(e, at, false, n);'),
        ('            e.tlbCheck(at.k, at.pc, r_off, 16);',
         '            tlbFast(e, at, false, 16);'),
        ('            e.tlbCheck(at.k, at.pc, w_off, 16);',
         '            tlbFast(e, at, true, 16);'),
        ('            e.tlbCheck(at.k, at.pc, r_off, 32);',
         '            tlbFast(e, at, false, 32);'),
        ('            e.tlbCheck(at.k, at.pc, w_off, 32);',
         '            tlbFast(e, at, true, 32);'),
        ('''pub fn beginMember(e: *Emit, o: []const Op) void {
    _ = .{ e, o };
}''',
         '''pub fn beginMember(e: *Emit, o: []const Op) void {
    var x: Ext = .{};
    for (o, 0..) |op, k| {
        if (isMemRead(op.h)) x.last_r = @intCast(k)
        else if (isMemWrite(op.h)) x.last_w = @intCast(k);
    }
    e.x.mem = x;
}'''),
    ])

    # 1d. emit.zig: invalidate D-TLB cache across generic() interpreter fallback
    edit('src/a64/jit/emit.zig', [
        ('''    e.x.stale = true;
    alu.exactNow(e);''',
         '''    e.x.stale = true;
    alu.exactNow(e);
    mem.invalidate(e);'''),
    ])

# ---------------------------------------------------------------------------
# 2. Expanded dead-flag (NZCV) elimination across pure inline gen/crc/vec ops
# ---------------------------------------------------------------------------
if OPT_NZCV:
    edit('src/a64/jit/alu.zig', [
        ('''const cm = @import("common.zig");''',
         '''const cm = @import("common.zig");
const gen = @import("generic.zig");
const vec = @import("vec.zig");
const crc = @import("crc.zig");'''),
        ('''fn effect(o: Op) Fx {
    return switch (jit.family(o.h)) {
        .bits => .none,
        .alu => switch (o.h) {
            .adds_i, .ands_i, .addsubs_r, .adds_rr, .ands_r => .write,
            .ccmp => .ccmp,
            .adc => if (o.g & 2 != 0) .adcs else .use,
            .csel => .use,
            else => .none,
        },
        // followed branches: no flags, no exit (ops.zig)
        .branch => if (o.h == .b_f or o.h == .bl_f) .none else .use,
        else => .use,
    };
}

pub fn beginMember(e: *Emit, o: []const Op) void {
    var x: Ext = .{};
    // Backward: is NZCV live after op k?
    var live = true; // the member ends in an exit or a hand-back
    var written = false;
    var k = o.len;
    while (k > 0) {
        k -= 1;
        const fx = effect(o[k]);''',
         '''fn vecPureNoExit(k: vec.Kind) bool {
    return switch (k) {
        .ld1, .st1, .ldn, .stn, .ld1s, .st1s, .ld1r, .ldpv, .stpv,
        .fp_bin, .fp_addp, .fp_minmax, .fp_mla, .fp_sqrt, .fp_cmp, .fp_cmp0,
        .fp_cvtf, .fp_cvtz, .fp_rint, .fp_cvti, .fp_cvtf2, .fp_cvtl, .fp_cvtn, .fp_across => false,
        else => true,
    };
}

fn effect(e: *Emit, o: Op) Fx {
    return switch (jit.family(o.h)) {
        .bits => .none,
        .alu => switch (o.h) {
            .adds_i, .ands_i, .addsubs_r, .adds_rr, .ands_r => .write,
            .ccmp => .ccmp,
            .adc => if (o.g & 2 != 0) .adcs else .use,
            .csel => .use,
            else => .none,
        },
        // followed branches: no flags, no exit (ops.zig)
        .branch => if (o.h == .b_f or o.h == .bl_f) .none else .use,
        .none => blk: {
            const raw = o.aux();
            if (gen.decode(raw)) |f| {
                if (gen.enabled(e, f)) {
                    break :blk switch (f.kind) {
                        .to_x, .from_x, .ins64, .movi, .logic, .dup,
                        .mrs_fp, .mrs_k, .msr_fp, .fmov1, .fimm,
                        .pauth_nop, .xpac, .mrs_cntvct => .none,
                        .msr_nzcv => .write,
                        else => .use,
                    };
                }
                break :blk .use;
            }
            if (vec.decode(raw)) |vv| {
                if (vec.enabled(e, vv) and vecPureNoExit(vv.k)) break :blk .none;
                break :blk .use;
            }
            if (crc.decode(raw)) |cc| {
                if (crc.enabled(e, cc)) break :blk .none;
                break :blk .use;
            }
            break :blk .use;
        },
        else => .use,
    };
}

pub fn beginMember(e: *Emit, o: []const Op) void {
    var x: Ext = .{};
    // Backward: is NZCV live after op k?
    var live = true; // the member ends in an exit or a hand-back
    var written = false;
    var k = o.len;
    while (k > 0) {
        k -= 1;
        const fx = effect(e, o[k]);'''),
        ('    for (o) |op| switch (effect(op)) {',
         '    for (o) |op| switch (effect(e, op)) {'),
    ])

# ---------------------------------------------------------------------------
# 3. Cross-page hot leaf-callee absorption + BLRAA/BLRAB return-site targets
# ---------------------------------------------------------------------------
if OPT_LEAF:
    # 3a. branch.zig: include BLRAA/BLRAB return sites in targets() & clusterEdges(),
    #     and expose isLeafBlock() helper for jitcore.zig
    edit('src/a64/jit/branch.zig', [
        ('''        .bl_f => .{ link(o), null },
        .blr => .{ b.end_pc, null },
        else => .{ null, null },''',
         '''        .bl_f => .{ link(o), null },
        .blr => .{ b.end_pc, null },
        .generic => if (gen.decode(o.aux())) |f| (if (f.kind == .pauth_br and f.q) .{ b.end_pc, null } else .{ null, null }) else .{ null, null },
        else => .{ null, null },'''),
        ('''        .bl => .{ .t = .{ b.end_pc, o.imm } },
        .blr => .{ .t = .{ b.end_pc, null } },
        .br => .{ .all = true },
        else => .{},''',
         '''        .bl => .{ .t = .{ b.end_pc, o.imm } },
        .blr => .{ .t = .{ b.end_pc, null } },
        .br => .{ .all = true },
        .generic => if (gen.decode(o.aux())) |f| (if (f.kind == .pauth_br) (if (f.q) .{ .t = .{ b.end_pc, null } } else .{ .all = true }) else .{}) else .{},
        else => .{},'''),
        ('''pub fn indirect(last: Op) bool {
    if (last.h == .br or last.h == .blr) return true;
    if (last.h == .generic) if (gen.decode(last.aux())) |f| return f.kind == .pauth_br;
    return false;
}''',
         '''pub fn indirect(last: Op) bool {
    if (last.h == .br or last.h == .blr) return true;
    if (last.h == .generic) if (gen.decode(last.aux())) |f| return f.kind == .pauth_br;
    return false;
}

/// True when `o` is a compact single-block returning leaf (ends in RET/BR or RETAA/RETAB).
pub fn isLeafOps(o: []const Op) bool {
    if (o.len == 0 or o.len > 24) return false;
    const last = o[o.len - 1];
    if (last.h == .br) return true;
    if (last.h == .generic) if (gen.decode(last.aux())) |f| return f.kind == .pauth_br and !f.q;
    // tier.zig appends a synthetic .goto after a .generic terminator (e.g. RETAA/RETAB).
    if (last.h == .goto and o.len >= 2 and o[o.len - 2].h == .generic) {
        if (gen.decode(o[o.len - 2].aux())) |f| return f.kind == .pauth_br and !f.q;
    }
    return false;
}'''),
    ])

    edit('src/a64/jit/emit.zig', [
        ('pub const indirect = branch.indirect;',
         'pub const indirect = branch.indirect;\npub const isLeafOps = branch.isLeafOps;'),
    ])

    # 3b. jitcore.zig: eagerly absorb up to 4 small already-compiled leaf callees as guest members
    edit('src/emu/jitcore.zig', [
        ('''        fn candidate(cpu: *Cpu, b: *const Block, t: u64) ?u32 {
            const set = kwemu.blockSet(t);
            for (cpu.priv.blocks[set..][0..2], set..) |*c, i| {
                if (c.pc != t) continue;
                if ((t ^ b.pc) >> 12 == 0) {
                    if (c.tgen != b.tgen or c.host >> 12 != b.host >> 12) continue;
                } else if (!current(cpu, c)) continue;
                if (c.jx.st == never or c.jx.st >= compiled or !I.supported(I.ops(cpu, c)[0]) or selfLoop(cpu, c)) return null;
                return @intCast(i);
            }
            return null;
        }''',
         '''        fn candidate(cpu: *Cpu, b: *const Block, t: u64) ?u32 {
            const set = kwemu.blockSet(t);
            for (cpu.priv.blocks[set..][0..2], set..) |*c, i| {
                if (c.pc != t) continue;
                if ((t ^ b.pc) >> 12 == 0) {
                    if (c.tgen != b.tgen or c.host >> 12 != b.host >> 12) continue;
                } else if (!current(cpu, c)) continue;
                if (c.jx.st == never or c.jx.st >= compiled or !I.supported(I.ops(cpu, c)[0]) or selfLoop(cpu, c)) return null;
                return @intCast(i);
            }
            return null;
        }

        /// Compact already-compiled leaf callee (e.g. objc_retain/release, lock, getter)
        /// that may join the caller's region as a guest member without spilling registers.
        fn leafCandidate(cpu: *Cpu, b: *const Block, t: u64) ?u32 {
            if (!@hasDecl(I, "isLeafOps")) return null;
            const set = kwemu.blockSet(t);
            for (cpu.priv.blocks[set..][0..2], set..) |*c, i| {
                if (c.pc != t) continue;
                if ((t ^ b.pc) >> 12 == 0) {
                    if (c.tgen != b.tgen or c.host >> 12 != b.host >> 12) continue;
                } else if (!current(cpu, c)) continue;
                if (c.jx.st < compiled or c.op == kwemu.op_gone) return null;
                const cops = I.ops(cpu, c);
                if (!I.supported(cops[0]) or selfLoop(cpu, c) or !I.isLeafOps(cops)) return null;
                return @intCast(i);
            }
            return null;
        }'''),
        ('''            var q: usize = 0;
            while (q < rg.n and rg.n < limit) : (q += 1) {
                const m = rg.block(q);
                for (I.ops(cpu, m)) |o| {
                    for (I.targets(o, m)) |t| {
                        if (rg.n == limit) return;
                        if (t) |pc| if (candidate(cpu, b, pc)) |i| addMember(rg, i);
                    }
                }
            }''',
         '''            var q: usize = 0;
            var guest_leaves: usize = 0;
            var guest_mask: u32 = 0;
            while (q < rg.n and rg.n < limit) : (q += 1) {
                // Do not BFS-expand outward from absorbed guest leaves.
                if (q < 32 and (guest_mask & (@as(u32, 1) << @intCast(q))) != 0) continue;
                const m = rg.block(q);
                for (I.ops(cpu, m)) |o| {
                    for (I.targets(o, m)) |t| {
                        if (rg.n == limit) return;
                        if (t) |pc| {
                            if (candidate(cpu, b, pc)) |i| {
                                addMember(rg, i);
                            } else if (guest_leaves < 4) {
                                if (leafCandidate(cpu, b, pc)) |i| {
                                    const before = rg.n;
                                    addMember(rg, i);
                                    if (rg.n > before) {
                                        guest_leaves += 1;
                                        if (before < 32) guest_mask |= @as(u32, 1) << @intCast(before);
                                    }
                                }
                            }
                        }
                    }
                }
            }'''),
    ])

# ---------------------------------------------------------------------------
# 4. Inline scalar FP16 conversions (FCVT S/D <-> H) & FP16 arithmetic (FPHP)
# ---------------------------------------------------------------------------
if OPT_FP16:
    edit('src/a64/jit/generic.zig', [
        ('''    /// Dd = Sn (h 0) or Sd = Dn (h 1) (FCVT)
    fcvt,''',
         '''    /// Dd = Sn (h 0) or Sd = Dn (h 1) (FCVT)
    fcvt,
    /// Scalar FP16 conversions: op 0 = Sd<-Hn, 1 = Dd<-Hn, 2 = Hd<-Sn, 3 = Hd<-Dn
    fcvt16,
    /// Scalar FP16 arithmetic (FEAT_FPHP): op 0 FMUL/FNMUL, 1 FDIV, 2 FADD, 3 FSUB
    farith16,'''),
        ('''    // Scalar FP16 fast inline ops (ftype 11): FMOV/FABS/FNEG (reg), FMOV (imm), FCSEL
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
    }''',
         '''    // Scalar FP16 fast inline ops (ftype 11): FMOV/FABS/FNEG, FCVT S/D<-H, FMOV(imm), FCSEL, FADD/FSUB/FMUL/FDIV/FNMUL
    if (raw & 0xffe0_0000 == 0x1ee0_0000) {
        if (bits(raw, 14, 10) == 0b10000) {
            const opc = bits(raw, 20, 15);
            if (opc <= 2) return .{ .kind = .fmov1, .d = d, .n = n, .h = 2, .op = @intCast(opc), .raw = raw, .fp16 = 1 };
            // FCVT Sd, Hn (0b000100) / FCVT Dd, Hn (0b000101): ARMv8.0 baseline (fp16 = 0)
            if (opc == 0b000100) return .{ .kind = .fcvt16, .d = d, .n = n, .op = 0, .raw = raw };
            if (opc == 0b000101) return .{ .kind = .fcvt16, .d = d, .n = n, .op = 1, .raw = raw };
        }
        if (bits(raw, 12, 10) == 0b100 and bits(raw, 9, 5) == 0) {
            const imm8: u8 = @intCast(bits(raw, 20, 13));
            return .{ .kind = .fimm, .d = d, .h = 2, .k = fa.expandImm(u16, imm8), .raw = raw, .fp16 = 1 };
        }
        if (bits(raw, 13, 10) == 0b1000) return null; // compare
        if (bits(raw, 11, 10) == 0b10) {
            const opc: u8 = @intCast(bits(raw, 15, 12));
            if (opc <= 3) return .{ .kind = .farith16, .d = d, .n = n, .m = m, .op = opc, .raw = raw, .fp16 = 1 };
            if (opc == 8) return .{ .kind = .farith16, .d = d, .n = n, .m = m, .op = 0, .neg = true, .raw = raw, .fp16 = 1 };
        }
        if (bits(raw, 11, 10) == 0b11) {
            return .{ .kind = .fcsel, .d = d, .n = n, .m = m, .h = 2, .k = ops.condMask(@intCast(bits(raw, 15, 12))), .raw = raw, .fp16 = 1 };
        }
        return null;
    }'''),
        ('''            0b000101 => if (h == 0) .{ .kind = .fcvt, .d = d, .n = n, .h = 0, .raw = raw } else null, // FCVT Dd, Sn
            0b000100 => if (h == 1) .{ .kind = .fcvt, .d = d, .n = n, .h = 1, .raw = raw } else null, // FCVT Sd, Dn''',
         '''            0b000101 => if (h == 0) .{ .kind = .fcvt, .d = d, .n = n, .h = 0, .raw = raw } else null, // FCVT Dd, Sn
            0b000100 => if (h == 1) .{ .kind = .fcvt, .d = d, .n = n, .h = 1, .raw = raw } else null, // FCVT Sd, Dn
            0b000111 => .{ .kind = .fcvt16, .d = d, .n = n, .op = if (h == 1) 3 else 2, .raw = raw }, // FCVT Hd, Sn / Dn'''),
        ('''        .farith, .fminmax => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.wr(vlo(f.d))),
        .fmadd => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.rd(vlo(f.a))).with(cm.wr(vlo(f.d))),
        .fsqrt, .fmov1, .fcvt, .frint => cm.rd(vlo(f.n)).with(cm.wr(vlo(f.d))),''',
         '''        .farith, .farith16, .fminmax => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.wr(vlo(f.d))),
        .fmadd => cm.rd(vlo(f.n)).with(cm.rd(vlo(f.m))).with(cm.rd(vlo(f.a))).with(cm.wr(vlo(f.d))),
        .fsqrt, .fmov1, .fcvt, .fcvt16, .frint => cm.rd(vlo(f.n)).with(cm.wr(vlo(f.d))),'''),
        ('''        .farith, .fminmax => .{ vlo(f.n), vlo(f.m), ops.zr },''',
         '''        .farith, .farith16, .fminmax => .{ vlo(f.n), vlo(f.m), ops.zr },'''),
        ('''        .farith, .fsqrt, .cvtf, .cvtz, .cvta, .fmadd, .cvtr => fpFast(e, f, at),''',
         '''        .farith, .fsqrt, .cvtf, .cvtz, .cvta, .fmadd, .cvtr => fpFast(e, f, at),
        .fcvt16 => emitFcvt16(e, f, at),
        .farith16 => emitFarith16(e, f, at),'''),
        ('''/// Push the i32 "FPCR selects round to nearest".
fn fpcrFast(e: *Emit) void {''',
         '''/// Emit inline h16 (in local `src`, low 16 bits) -> normal/zero f32 bits (stored in `dst`),
/// leaving i32 (1 = exact normal or +-0.0, 0 = subnormal/Inf/NaN) on stack.
fn h16ToF32Checked(e: *Emit, src: u32, dst: u32, tmp: u32) void {
    // tmp = h & 0x7fff; exp = tmp >> 10
    e.get(src);
    e.k64(0x7fff);
    e.op(W.i64_and);
    e.tee(tmp);
    e.k64(10);
    e.op(W.i64_shr_u);
    e.k64(1);
    e.op(W.i64_sub);
    e.k64(30); // (exp - 1) <u 30 <=> 1 <= exp <= 30 (normal)
    e.op(W.i64_lt_u);
    e.open(W.@"if", W.i32_t);
    // Normal: ((src & 0x8000) << 16) | ((tmp + (112 << 10)) << 13)
    e.get(src);
    e.k64(0x8000);
    e.op(W.i64_and);
    e.k64(16);
    e.op(W.i64_shl);
    e.get(tmp);
    e.k64(112 << 10);
    e.op(W.i64_add);
    e.k64(13);
    e.op(W.i64_shl);
    e.op(W.i64_or);
    e.set(dst);
    e.k32(1);
    e.op(W.@"else");
    // +-0.0: tmp == 0 -> (src & 0x8000) << 16
    e.get(tmp);
    e.op(W.i64_eqz);
    e.open(W.@"if", W.i32_t);
    e.get(src);
    e.k64(0x8000);
    e.op(W.i64_and);
    e.k64(16);
    e.op(W.i64_shl);
    e.set(dst);
    e.k32(1);
    e.op(W.@"else");
    e.k32(0);
    e.close();
    e.close();
}

/// Inline scalar FP16 conversions (FCVT S/D <- H, FCVT H <- S/D).
fn emitFcvt16(e: *Emit, f: Fast, at: At) void {
    const t0 = cm.l_t;
    const t1 = cm.l_t + 1;
    const t2 = cm.l_t + 2;
    const ln = srcLocal(e, vlo(f.n), cm.l_t + 4);
    switch (f.op) {
        0 => {
            // FCVT Sd, Hn: normals & +-0.0 are 100% exact under ALL FPCR values!
            h16ToF32Checked(e, ln, t0, t1);
            e.open(W.@"if", W.void_t);
            e.get(t0);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            fpSlow(e, f, at);
            e.close();
        },
        1 => {
            // FCVT Dd, Hn: normals & +-0.0 are 100% exact under ALL FPCR values!
            e.get(ln);
            e.k64(0x7fff);
            e.op(W.i64_and);
            e.tee(t1);
            e.k64(10);
            e.op(W.i64_shr_u);
            e.k64(1);
            e.op(W.i64_sub);
            e.k64(30);
            e.op(W.i64_lt_u);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(0x8000);
            e.op(W.i64_and);
            e.k64(48);
            e.op(W.i64_shl);
            e.get(t1);
            e.k64(1008 << 10);
            e.op(W.i64_add);
            e.k64(42);
            e.op(W.i64_shl);
            e.op(W.i64_or);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            e.get(t1);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(0x8000);
            e.op(W.i64_and);
            e.k64(48);
            e.op(W.i64_shl);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            fpSlow(e, f, at);
            e.close();
            e.close();
        },
        2 => {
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
        },
    }
}

/// Inline scalar FP16 arithmetic (FADD/FSUB/FMUL/FDIV/FNMUL H, FEAT_FPHP).
/// Computes in binary32 (24 significand bits >= 2*11 + 2, so zero double-rounding
/// under RNE for +, -, *, /!) when both inputs are normal/+-0, FPCR.(RMode|FZ16)==0,
/// FPSR.IXC is already set, and the result is a normal binary16 (exp32 in 113..141) or exact +-0.0.
fn emitFarith16(e: *Emit, f: Fast, at: At) void {
    const t0 = cm.l_t;
    const t1 = cm.l_t + 1;
    const t2 = cm.l_t + 2;
    const t3 = cm.l_t + 3;
    const ln = srcLocal(e, vlo(f.n), cm.l_t + 4);
    const lm = srcLocal(e, vlo(f.m), cm.l_t + 5);
    const fpcr_mask: u64 = @as(u64, (@as(u32, 3) << c.FPCR_RMODE_SHIFT) | c.FPCR_FZ16);
    const ixc: u64 = @as(u64, c.FPSR_IXC) << 32;

    // Check FPCR.(RMode|FZ16) == 0 && FPSR.IXC != 0, plus both inputs normal or +-0.0
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i64_load, 2, fpcr_off);
    e.k64(fpcr_mask | ixc);
    e.op(W.i64_and);
    e.k64(ixc);
    e.op(W.i64_eq);
    e.open(W.@"if", W.void_t);
    h16ToF32Checked(e, ln, t0, t2);
    h16ToF32Checked(e, lm, t1, t2);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    pushF(e, t0, false);
    pushF(e, t1, false);
    e.op(switch (f.op) {
        0 => Fo.f32_mul,
        1 => Fo.f32_div,
        2 => Fo.f32_add,
        else => Fo.f32_sub,
    });
    if (f.neg) e.op(Fo.f32_neg);
    popF(e, t3, false);
    // t2 = abs(t3)
    e.get(t3);
    e.k64(0x7fff_ffff);
    e.op(W.i64_and);
    e.tee(t2);
    e.k64(23);
    e.op(W.i64_shr_u);
    e.k64(113);
    e.op(W.i64_sub);
    e.k64(29); // normal binary16 result (113..141)
    e.op(W.i64_lt_u);
    e.open(W.@"if", W.void_t);
    e.get(t3);
    e.k64(16);
    e.op(W.i64_shr_u);
    e.k64(0x8000);
    e.op(W.i64_and);
    e.get(t2);
    e.k64(0x0fff);
    e.op(W.i64_add);
    e.get(t2);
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
    // Exact +-0.0 result (never underflows from normal f16 inputs in f32!)
    e.get(t2);
    e.op(W.i64_eqz);
    e.open(W.@"if", W.void_t);
    e.get(t3);
    e.k64(16);
    e.op(W.i64_shr_u);
    e.k64(0x8000);
    e.op(W.i64_and);
    cm.setScalar(e, vlo(f.d));
    e.op(W.@"else");
    fpSlow(e, f, at);
    e.close();
    e.close();
    e.op(W.@"else");
    fpSlow(e, f, at);
    e.close();
    e.op(W.@"else");
    fpSlow(e, f, at);
    e.close();
}

/// Push the i32 "FPCR selects round to nearest".
fn fpcrFast(e: *Emit) void {'''),
    ])

# 5. Append v5 JIT unit + lockstep tests
test_file = Path('kw-v5-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v5-opt (dtlb={OPT_DTLB}, nzcv={OPT_NZCV}, leaf={OPT_LEAF}, fp16={OPT_FP16}) to {target}')
