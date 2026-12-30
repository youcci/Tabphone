// SPDX-License-Identifier: GPL-2.0-only
// Standalone: zig test kw-v31-opt-test.zig
// Integrated: zig build test runs Integration natively and under all 6 wasm64+jit configs.
const std = @import("std");
const t = std.testing;
const v31 = @import("src/a64/kwv31.zig");

fn encMov(rd: u32, rm: u32) u32 {
    return 0xaa00_03e0 | (rm << 16) | rd;
}

fn encCmp(rn: u32, rm: u32) u32 {
    return 0xeb00_001f | (rm << 16) | (rn << 5);
}

fn encBrk(imm16: u32) u32 {
    return 0xd420_0000 | ((imm16 & 0xffff) << 5);
}

const enc_nop: u32 = 0xd503_201f;
const enc_beq_p8: u32 = 0x5400_0040;
const enc_ret: u32 = 0xd65f_03c0;
const enc_retab: u32 = 0xd65f_0fff;
const enc_retaa: u32 = 0xd65f_0bff;

fn pacSeq(a: u32, b: u32, swap_cmp: bool, brk_imm: u32) [5]u32 {
    return .{
        encMov(b, a),
        enc_nop,
        if (swap_cmp) encCmp(b, a) else encCmp(a, b),
        enc_beq_p8,
        encBrk(brk_imm),
    };
}

test "v31: matchPacCheck accepts all valid arm64e PAC-NOP sequences" {
    for (0..31) |a| {
        const b = (a + 7) % 31;
        for ([_]bool{ false, true }) |swap| {
            for ([_]u32{ 0, 0xc470, 0xc472, 0xffff }) |imm| {
                const s = pacSeq(@intCast(a), @intCast(b), swap, imm);
                const m = v31.matchPacCheck(s[0], s[1], s[2], s[3], s[4]) orelse
                    return error.TestUnexpectedResult;
                try t.expectEqual(@as(u8, @intCast(a)), m.a);
                try t.expectEqual(@as(u8, @intCast(b)), m.b);
            }
        }
    }
}

test "v31: matchPacCheck rejects every non-matching encoding variant" {
    const good = pacSeq(17, 16, false, 0xc472);
    try t.expect(v31.matchPacCheck(good[0], good[1], good[2], good[3], good[4]) != null);

    // A == 31, B == 31, A == B
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(encMov(16, 31), enc_nop, encCmp(31, 16), enc_beq_p8, encBrk(0xc472)));
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(encMov(31, 17), enc_nop, encCmp(17, 31), enc_beq_p8, encBrk(0xc472)));
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(encMov(16, 16), enc_nop, encCmp(16, 16), enc_beq_p8, encBrk(0xc472)));

    // 32-bit mov, non-nop w1, wrong cmp regs/shift/width/rd, wrong branch, non-brk
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0] & 0x7fff_ffff, good[1], good[2], good[3], good[4]));
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], 0xd503_203f, good[2], good[3], good[4]));
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], good[1], encCmp(17, 15), good[3], good[4]));
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], good[1], good[2] | (1 << 10), good[3], good[4]));
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], good[1], good[2] | (1 << 22), good[3], good[4]));
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], good[1], good[2] & 0x7fff_ffff, good[3], good[4]));
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], good[1], (good[2] & ~@as(u32, 31)) | 1, good[3], good[4]));
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], good[1], good[2], 0x5400_0041, good[4])); // b.ne +8
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], good[1], good[2], 0x5400_0060, good[4])); // b.eq +12
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], good[1], good[2], good[3], 0xd400_0001)); // svc #0
    try t.expectEqual(@as(?v31.PacCheck, null), v31.matchPacCheck(good[0], good[1], good[2], good[3], enc_nop));
}

test "v31: inSharedCache boundaries" {
    try t.expect(!v31.inSharedCache(0x0));
    try t.expect(!v31.inSharedCache(0x40_0000));
    try t.expect(!v31.inSharedCache(0x1_7fff_fffc));
    try t.expect(v31.inSharedCache(0x1_8000_0000));
    try t.expect(v31.inSharedCache(0x1_8040_b6b0));
    try t.expect(v31.inSharedCache(0x1_8065_d6e4));
    try t.expect(v31.inSharedCache(0x2_ffff_fffc));
    try t.expect(!v31.inSharedCache(0x3_0000_0000));
    try t.expect(!v31.inSharedCache(0xffff_ffff_ffff_fffc));
}

pub fn Integration(comptime mach: type, comptime tier: type, comptime kw: type, comptime jc: type, comptime jit: type, comptime leaf: type) type {
    return struct {
        const ops = @import("src/a64/ops.zig");
        const c = @import("src/a64/common.zig");
        const Machine = mach.Machine;
        const RX: u64 = 2 | 8;
        const RW: u64 = 2 | 4;
        const svc = mach.svc0;

        fn addi(rd: u32, rn: u32, imm12: u32) u32 {
            return 0x9100_0000 | ((imm12 & 0xfff) << 10) | (rn << 5) | rd;
        }
        fn movz(rd: u32, imm16: u32) u32 {
            return 0xd280_0000 | ((imm16 & 0xffff) << 5) | rd;
        }
        fn cmpi(rn: u32, imm12: u32) u32 {
            return 0xf100_001f | ((imm12 & 0xfff) << 10) | (rn << 5);
        }
        fn ldr64(rt: u32, rn: u32, off_bytes: u32) u32 {
            return 0xf940_0000 | (((off_bytes >> 3) & 0xfff) << 10) | (rn << 5) | rt;
        }
        fn str32(rt: u32, rn: u32) u32 {
            return 0xb900_0000 | (rn << 5) | rt;
        }
        fn bcond(cond: u32, delta_bytes: i32) u32 {
            const imm19: u32 = @bitCast(@divExact(delta_bytes, 4));
            return 0x5400_0000 | ((imm19 & 0x7ffff) << 5) | (cond & 15);
        }
        fn bl(from: u64, to: u64) u32 {
            const off: u32 = @truncate(@as(u64, @bitCast(@divExact(@as(i64, @bitCast(to -% from)), 4))));
            return 0x9400_0000 | (off & 0x3ff_ffff);
        }
        fn csel(rd: u32, rn: u32, rm: u32, cond: u32) u32 {
            return 0x9a80_0000 | (rm << 16) | ((cond & 15) << 12) | (rn << 5) | rd;
        }
        fn adc(rd: u32, rn: u32, rm: u32) u32 {
            return 0x9a00_0000 | (rm << 16) | (rn << 5) | rd;
        }
        fn mrsNzcv(rd: u32) u32 {
            return 0xd53b_4200 | rd;
        }

        fn blockAt(cpu: *kw.Cpu, pc: u64) ?*kw.Block {
            for (cpu.priv.blocks[kw.blockSet(pc)..][0..kw.block_ways]) |*b| {
                if (b.pc == pc and b.op != kw.op_gone) return b;
            }
            return null;
        }

        fn mapCode(m: *Machine, page_va: u64, off: usize, words: []const u32) void {
            const pa = m.frame();
            m.map(page_va, pa, RX);
            const dst = m.bytes(pa);
            @memcpy(dst[off..][0 .. words.len * 4], std.mem.sliceAsBytes(words));
        }

        fn emitSize(m: *Machine, pc: u64) !struct { len: usize, flags_write: bool, flags_read: bool } {
            const b = try m.cpu.lookupIn(tier.Blocks, pc);
            const all = jit.ops(m.cpu, b);
            var u: usize = 0;
            while (u < all.len and jit.supported(all[u])) u += 1;
            var e: jit.Emit = .{
                .buf = &m.cpu.priv.jit.buf,
                .mem32 = m.cpu.priv.jit.caps & jc.cap_mem32 != 0,
                .table = m.cpu.priv.jit.caps & jc.cap_table != 0,
                .simd = m.cpu.priv.jit.caps & jc.cap_simd != 0,
            };
            var use = jit.blockUse(all[0..u]);
            if (comptime @hasDecl(jit, "refineFlagsUse")) {
                jit.refineFlagsUse(&e, m.cpu, null, &.{}, b, u, false, &use);
            }
            var limit: usize = b.n;
            const len = try jit.C.emitModuleEx(m.cpu, b, null, &limit, false);
            return .{ .len = len, .flags_write = use.flags_write, .flags_read = use.flags_read };
        }

        fn lockstep(p: *leaf.Pair, pc: u64, init_fn: *const fn (*Machine) void, budgets: []const u64, want_ev: u32) !void {
            for (budgets) |budget| {
                for (&p.m) |*m| {
                    m.regs = .{};
                    m.regs.pc = pc;
                    init_fn(m);
                }
                var ev: u32 = mach.EV_BUDGET;
                while (ev == mach.EV_BUDGET) {
                    ev = try p.run(budget);
                }
                try t.expectEqual(want_ev, ev);
            }
        }

        test "a64 jit v31: PAC-NOP fold keeps single linear-skip block, exact 4-insn retire, and lockstep" {
            if (comptime !v31.pac_fold) return error.SkipZigTest;
            var p = try leaf.Pair.init(4 << 20);
            defer p.deinit();
            const pc: u64 = 0x10000;
            const s0 = pacSeq(17, 16, false, 0xc472);
            const s1 = pacSeq(16, 15, true, 0xc470);
            const prog = [_]u32{
                s0[0], s0[1], s0[2], s0[3], s0[4],
                addi(16, 16, 8),
                s1[0], s1[1], s1[2], s1[3], s1[4],
                csel(2, 16, 15, 0), // EQ -> x16
                csel(3, 16, 15, 1), // NE -> x15
                adc(4, 15, 17), // C == 1 -> x15 + x17 + 1
                mrsNzcv(5), // 0x6000_0000
                svc,
            };
            p.code(pc, &prog);

            // Decode check: single block of 4 + 1 + 4 + 4 + 1 = 14 retired insns (NOT 16!).
            const b = try p.m[0].cpu.lookupIn(tier.Blocks, pc);
            try t.expectEqual(@as(u16, 14), b.ninsn);
            try t.expectEqual(@as(u8, 0), b.flags & 1); // non-linear validation path
            const bops = p.m[0].cpu.opArena(ops.Op)[p.m[0].cpu.opIndex(b.op)..][0..b.n];
            try t.expectEqual(ops.H.mov, bops[0].h);
            try t.expectEqual(ops.H.nop, bops[1].h);
            try t.expectEqual(ops.H.nop, bops[2].h);
            try t.expectEqual(v31.nop_const_eq, bops[2].d);
            try t.expectEqual(ops.H.b_f, bops[3].h);
            try t.expectEqual(pc + 20, bops[3].imm);
            try t.expectEqual(ops.H.add_i, bops[4].h);
            try t.expectEqual(ops.H.b_f, bops[8].h);
            try t.expectEqual(pc + 44, bops[8].imm);

            const Init = struct {
                fn f(m: *Machine) void {
                    m.regs.x[17] = 0x1234_5678_9abc_def0;
                    m.regs.x[16] = 0xdead_beef;
                    m.regs.x[15] = 0xbad0_0000;
                    m.regs.nzcv = 0x9000_0000;
                }
            };
            // Run hot (JIT compiled on wasm64) and across short budgets (single-step + tier).
            for (0..6) |_| try lockstep(&p, pc, Init.f, &.{ 100, 1, 2, 3, 4, 5, 8, 9, 13, 14 }, mach.EV_SYSCALL);
            try t.expectEqual(v31.eq_nzcv, p.m[0].regs.nzcv);
            try t.expectEqual(@as(u64, v31.eq_nzcv), p.m[0].regs.x[5]);
        }

        test "a64 jit v31: PAC-NOP mid-sequence jump traps, fault PC after brk exact, page end and SMC safe" {
            if (comptime !v31.pac_fold) return error.SkipZigTest;
            var p = try leaf.Pair.init(4 << 20);
            defer p.deinit();

            // 1. Mid-sequence jump directly to cmp (offset +8) with x17 != x16 must trap on brk!
            const base: u64 = 0x10000;
            const s = pacSeq(17, 16, false, 0xc472);
            p.code(base, &.{ s[0], s[1], s[2], s[3], s[4], ldr64(0, 10, 0), svc });
            const MidInit = struct {
                fn f(m: *Machine) void {
                    m.regs.x[17] = 1;
                    m.regs.x[16] = 2;
                }
            };
            try lockstep(&p, base + 8, MidInit.f, &.{ 100, 2 }, mach.EV_BREAKPOINT);
            try t.expectEqual(base + 16, p.m[0].regs.pc);

            // 2. Faulting load right after brk (offset +20): exact fault PC, icount (+4), NZCV=0x60000000.
            const FaultInit = struct {
                fn f(m: *Machine) void {
                    m.regs.x[17] = 0x42;
                    m.regs.x[10] = 0x9_0000; // unmapped -> PageFault
                    m.regs.nzcv = 0x8000_0000;
                }
            };
            for (0..4) |_| {
                const start_ic = p.m[0].cpu.icount;
                try lockstep(&p, base, FaultInit.f, &.{100}, mach.EV_FAULT);
                try t.expectEqual(@as(u64, 4), p.m[0].cpu.icount - start_ic);
                try t.expectEqual(base + 20, p.m[0].regs.pc);
                try t.expectEqual(v31.eq_nzcv, p.m[0].regs.nzcv);
                try t.expectEqual(@as(u64, 0x42), p.m[0].regs.x[16]);
            }

            // 3. Exact page-end PAC-NOP (off = 4076) and straddling page-end (off = 4080, must not fold).
            const p0: u64 = 0x60000;
            const p1: u64 = 0x61000;
            for (&p.m) |*m| {
                const pa0 = m.frame();
                const pa1 = m.frame();
                m.map(p0, pa0, RX);
                m.map(p1, pa1, RX);
                const d0 = m.bytes(pa0);
                const d1 = m.bytes(pa1);
                @memcpy(d0[4076..4096], std.mem.sliceAsBytes(&s));
                @memcpy(d1[0..4], std.mem.sliceAsBytes(&[_]u32{svc}));
            }
            const b_end = try p.m[0].cpu.lookupIn(tier.Blocks, p0 + 4076);
            try t.expectEqual(@as(u16, 4), b_end.ninsn);
            try t.expectEqual(p1, b_end.end_pc);
            const PageEndInit = struct {
                fn f(m: *Machine) void {
                    m.regs.x[17] = 0x777;
                }
            };
            for (0..4) |_| try lockstep(&p, p0 + 4076, PageEndInit.f, &.{ 100, 3, 4 }, mach.EV_SYSCALL);

            // Straddling (off = 4080): brk lands on next page -> must NOT fold, still exact.
            const p2: u64 = 0x62000;
            const p3: u64 = 0x63000;
            for (&p.m) |*m| {
                const pa2 = m.frame();
                const pa3 = m.frame();
                m.map(p2, pa2, RX);
                m.map(p3, pa3, RX);
                @memcpy(m.bytes(pa2)[4080..4096], std.mem.sliceAsBytes(s[0..4]));
                @memcpy(m.bytes(pa3)[0..8], std.mem.sliceAsBytes(&[_]u32{ s[4], svc }));
            }
            const b_strad = try p.m[0].cpu.lookupIn(tier.Blocks, p2 + 4080);
            try t.expectEqual(@as(u8, 1), b_strad.flags & 1); // ordinary linear decode
            for (0..4) |_| try lockstep(&p, p2 + 4080, PageEndInit.f, &.{ 100, 3 }, mach.EV_SYSCALL);

            // 4. SMC: rewriting b.eq +8 to b.ne +8 via writable alias must invalidate and hit brk!
            p.leafPage(0); // RX at 0x20000, RW alias at 0x30000
            p.put(leaf.leaf + 0x100, &.{ s[0], s[1], s[2], s[3], s[4], movz(0, 55), svc });
            for (0..4) |_| try lockstep(&p, leaf.leaf + 0x100, PageEndInit.f, &.{100}, mach.EV_SYSCALL);
            try t.expectEqual(@as(u64, 55), p.m[0].regs.x[0]);
            for (&p.m) |*m| {
                m.regs.pc = 0x50000; // patch: str w1, [x0]; ic ivau, x0; isb; svc
                m.regs.x[0] = 0x30100 + 12; // alias of b.eq +8
                m.regs.x[1] = 0x5400_0041; // b.ne +8 (not taken -> falls into brk!)
            }
            try t.expectEqual(mach.EV_SYSCALL, try p.run(100));
            try lockstep(&p, leaf.leaf + 0x100, PageEndInit.f, &.{100}, mach.EV_BREAKPOINT);
            try t.expectEqual(leaf.leaf + 0x100 + 16, p.m[0].regs.pc);
        }

        test "a64 jit v31: shared-cache RET dead-NZCV elides sync and drops flags_write, non-cache preserves NZCV" {
            if (comptime !v31.ret_dead_nzcv or !jc.enabled) return error.SkipZigTest;
            var m = try Machine.initSize(t.allocator, 4 << 20);
            defer m.deinit();
            m.cpu.priv.a64.isa |= c.featureBit(.paca);

            const sc_page: u64 = 0x1_8040_b000;
            const lo_page: u64 = 0x40_0000;
            const s = pacSeq(17, 16, false, 0xc472);

            // Case A: folded PAC-NOP + pure ALU + RET
            const fn_pac_ret = [_]u32{ s[0], s[1], s[2], s[3], s[4], addi(0, 16, 8), enc_ret };
            // Case B: behind-branch short-if (cmp x0,#0; b.eq +8; add x0,x0,#1; ret)
            const fn_short_if = [_]u32{ cmpi(0, 0), bcond(0, 8), addi(0, 0, 1), enc_ret };
            // Case C: behind-branch side-exit + ldr + RET
            const fn_side_ldr = [_]u32{ cmpi(0, 0), bcond(0, 12), ldr64(0, 1, 0), enc_ret, movz(0, 7), enc_ret };
            // Case D: behind-branch RETAB
            const fn_retab = [_]u32{ cmpi(0, 0), bcond(0, 8), addi(0, 0, 3), enc_retab };
            // Case E: straight-line cmp; ret (CoreFoundation -moutline stack check!)
            const fn_outline = [_]u32{ ldr64(8, 0, 0), ldr64(9, 1, 0), encCmp(8, 9), enc_ret };

            const sc_pa = m.frame();
            const lo_pa = m.frame();
            m.map(sc_page, sc_pa, RX);
            m.map(lo_page, lo_pa, RX);
            inline for (.{
                .{ 0x100, fn_pac_ret },
                .{ 0x200, fn_short_if },
                .{ 0x300, fn_side_ldr },
                .{ 0x400, fn_retab },
                .{ 0x6e4, fn_outline },
            }) |entry| {
                const off = entry[0];
                const code = entry[1];
                @memcpy(m.bytes(sc_pa)[off..][0 .. code.len * 4], std.mem.sliceAsBytes(&code));
                @memcpy(m.bytes(lo_pa)[off..][0 .. code.len * 4], std.mem.sliceAsBytes(&code));
            }

            if (comptime v31.pac_fold) {
                const sc_a = try emitSize(&m, sc_page + 0x100);
                const lo_a = try emitSize(&m, lo_page + 0x100);
                try t.expect(!sc_a.flags_write and !sc_a.flags_read);
                try t.expect(lo_a.flags_write);
                try t.expect(sc_a.len < lo_a.len);
            }

            const sc_b = try emitSize(&m, sc_page + 0x200);
            const lo_b = try emitSize(&m, lo_page + 0x200);
            try t.expect(!sc_b.flags_write and !sc_b.flags_read);
            try t.expect(lo_b.flags_write);
            try t.expect(sc_b.len < lo_b.len);

            const sc_c = try emitSize(&m, sc_page + 0x300);
            const lo_c = try emitSize(&m, lo_page + 0x300);
            try t.expect(sc_c.flags_write); // cold side-exit + ldr hand-back still sync NZCV
            try t.expect(lo_c.flags_write);

            const sc_d = try emitSize(&m, sc_page + 0x400);
            const lo_d = try emitSize(&m, lo_page + 0x400);
            try t.expect(!sc_d.flags_write and !sc_d.flags_read);
            try t.expect(lo_d.flags_write);
            try t.expect(sc_d.len < lo_d.len);

            // CRITICAL SAFETY: straight-line cmp; ret MUST keep flags_write and exact Wasm size!
            const sc_e = try emitSize(&m, sc_page + 0x6e4);
            const lo_e = try emitSize(&m, lo_page + 0x6e4);
            try t.expect(sc_e.flags_write);
            try t.expect(lo_e.flags_write);
        }

        test "a64 jit v31: CoreFoundation straight-line cmp;ret preserves NZCV bit-for-bit in shared cache" {
            if (comptime !v31.ret_dead_nzcv) return error.SkipZigTest;
            var p = try leaf.Pair.init(4 << 20);
            defer p.deinit();

            const sc_page: u64 = 0x1_8065_d000;
            const data_va: u64 = 0x4_0000;
            const helper_va = sc_page + 0x6e4;
            const caller_va = sc_page + 0x600;
            const csel_helper_va = sc_page + 0x720;
            const double_cmp_va = sc_page + 0x760;

            // Outlined stack-guard helper: ldr x8,[x0]; ldr x9,[x1]; cmp x8,x9; ret
            const helper = [_]u32{ ldr64(8, 0, 0), ldr64(9, 1, 0), encCmp(8, 9), enc_ret };
            // Straight-line cmp; csel; ret (NOT behind a branch -> must preserve NZCV!)
            const csel_helper = [_]u32{ encCmp(8, 9), csel(2, 8, 9, 0), enc_ret };
            // Branch followed by a SECOND unconsumed cmp; ret (must preserve 2nd cmp's NZCV!)
            const double_cmp = [_]u32{ cmpi(3, 0), bcond(0, 12), encCmp(8, 9), enc_ret, enc_ret };

            // Caller calls helper_va, then branches on NZCV (b.ne -> fail; else ok)
            const caller = [_]u32{
                bl(caller_va, helper_va),
                bcond(1, 12), // b.ne +12 (fail)
                movz(0, 42),
                svc,
                movz(0, 99),
                svc,
            };

            for (&p.m) |*m| {
                const pa = m.frame();
                m.map(sc_page, pa, RX);
                @memcpy(m.bytes(pa)[0x600..][0 .. caller.len * 4], std.mem.sliceAsBytes(&caller));
                @memcpy(m.bytes(pa)[0x6e4..][0 .. helper.len * 4], std.mem.sliceAsBytes(&helper));
                @memcpy(m.bytes(pa)[0x720..][0 .. csel_helper.len * 4], std.mem.sliceAsBytes(&csel_helper));
                @memcpy(m.bytes(pa)[0x760..][0 .. double_cmp.len * 4], std.mem.sliceAsBytes(&double_cmp));
                m.map(sc_page + 0x1000, m.frame(), RX);
                @memcpy(m.at(sc_page + 0x1000)[0..4], std.mem.sliceAsBytes(&[_]u32{svc}));
            }

            // Test equal, less, greater, signed-overflow values across full lockstep (exact NZCV!).
            const pairs = [_][2]u64{
                .{ 0x1111_2222_3333_4444, 0x1111_2222_3333_4444 },
                .{ 0x1111_2222_3333_4444, 0x1111_2222_3333_4445 },
                .{ 0x8000_0000_0000_0000, 1 },
                .{ 0x7fff_ffff_ffff_ffff, 0xffff_ffff_ffff_ffff },
            };
            for (pairs) |ab| {
                for (0..4) |_| {
                    for (&p.m) |*m| {
                        m.regs = .{};
                        m.regs.pc = caller_va;
                        m.regs.x[0] = data_va;
                        m.regs.x[1] = data_va + 8;
                        std.mem.writeInt(u64, m.at(data_va)[0..8], ab[0], .little);
                        std.mem.writeInt(u64, m.at(data_va + 8)[0..8], ab[1], .little);
                    }
                    try t.expectEqual(mach.EV_SYSCALL, try p.run(200));
                    const want: u64 = if (ab[0] == ab[1]) 42 else 99;
                    try t.expectEqual(want, p.m[0].regs.x[0]);
                }

                // Also verify csel_helper and double_cmp preserve exact NZCV bit-for-bit!
                for ([_]u64{ csel_helper_va, double_cmp_va }) |fn_va| {
                    for (0..4) |_| {
                        for (&p.m) |*m| {
                            m.regs = .{};
                            m.regs.pc = fn_va;
                            m.regs.x[3] = 1; // not taken on double_cmp's b.eq
                            m.regs.x[8] = ab[0];
                            m.regs.x[9] = ab[1];
                            m.regs.x[30] = sc_page + 0x1000;
                        }
                        try t.expectEqual(mach.EV_SYSCALL, try p.run(200));
                    }
                }
            }
        }

        test "a64 jit v31: shared-cache side-exit and fault handback still deliver exact NZCV" {
            if (comptime !v31.ret_dead_nzcv) return error.SkipZigTest;
            var p = try leaf.Pair.init(4 << 20);
            defer p.deinit();

            const sc_page: u64 = 0x1_8040_c000;
            const fn_va = sc_page + 0x100;
            const slow_va = sc_page + 0x110;
            const ret_va = sc_page + 0x200;

            // fn_va: cmp x0, #0; b.eq slow_va; ldr x2, [x1]; ret
            // slow_va: svc #0 (must see exact NZCV = 0x6000_0000!)
            const code = [_]u32{
                cmpi(0, 0),
                bcond(0, 12), // -> slow_va (0x104 + 12 = 0x110)
                ldr64(2, 1, 0),
                enc_ret,
                svc, // slow_va
            };
            for (&p.m) |*m| {
                const pa = m.frame();
                m.map(sc_page, pa, RX);
                @memcpy(m.bytes(pa)[0x100..][0 .. code.len * 4], std.mem.sliceAsBytes(&code));
                @memcpy(m.bytes(pa)[0x200..0x204], std.mem.sliceAsBytes(&[_]u32{svc}));
            }

            // 1. Taken side-exit (x0 == 0): must match reference NZCV bit-for-bit!
            for (0..4) |_| {
                for (&p.m) |*m| {
                    m.regs = .{};
                    m.regs.pc = fn_va;
                    m.regs.x[0] = 0;
                    m.regs.x[1] = 0x40000;
                    m.regs.x[30] = ret_va;
                    m.regs.nzcv = 0x9000_0000;
                }
                try t.expectEqual(mach.EV_SYSCALL, try p.run(100));
                try t.expectEqual(slow_va + 4, p.m[0].regs.pc);
                try t.expectEqual(v31.eq_nzcv, p.m[0].regs.nzcv);
            }

            // 2. Faulting load after b.eq (x0 == 5, x1 unmapped): fault hand-back must deliver exact NZCV!
            for (0..4) |_| {
                for (&p.m) |*m| {
                    m.regs = .{};
                    m.regs.pc = fn_va;
                    m.regs.x[0] = 5;
                    m.regs.x[1] = 0x9_0000; // unmapped
                    m.regs.x[30] = ret_va;
                    m.regs.nzcv = 0x9000_0000;
                }
                try t.expectEqual(mach.EV_FAULT, try p.run(100));
                try t.expectEqual(fn_va + 8, p.m[0].regs.pc);
                try t.expectEqual(@as(u32, 0x2000_0000), p.m[0].regs.nzcv); // 5 - 0: N=0, Z=0, C=1, V=0
            }

            // 3. Hot path (x0 == 5, x1 mapped): registers, memory, pc, icount match reference!
            for (0..4) |_| {
                for (&p.m) |*m| {
                    m.regs = .{};
                    m.regs.pc = fn_va;
                    m.regs.x[0] = 5;
                    m.regs.x[1] = 0x40000;
                    m.regs.x[30] = ret_va;
                    std.mem.writeInt(u64, m.at(0x40000)[0..8], 0xcafe_babe, .little);
                }
                const e = p.m[0].run(100);
                const er = p.m[1].runRef(100);
                try t.expectEqual(mach.EV_SYSCALL, e);
                try t.expectEqual(er, e);
                try t.expectEqual(p.m[1].cpu.icount, p.m[0].cpu.icount);
                try t.expectEqual(p.m[1].regs.pc, p.m[0].regs.pc);
                try t.expectEqual(@as(u64, 0xcafe_babe), p.m[0].regs.x[2]);
            }
        }

        test "a64 jit v31: hard invariants (KW_CPU_SIZE == 24 MiB, Op == 16 B) and PAC-NOP leaf inlining" {
            try t.expectEqual(@as(usize, 24 * 1024 * 1024), kw.cpu_size);
            try t.expectEqual(@as(usize, 16), @sizeOf(ops.Op));
            if (comptime !v31.pac_fold) return;

            var p = try leaf.Pair.init(4 << 20);
            defer p.deinit();
            p.leafPage(0); // RX at leaf.leaf (0x20000)
            const caller_pc = leaf.home + 0x100;
            const callee_pc = leaf.leaf + 0x100;
            const s = pacSeq(17, 16, false, 0xc472);
            p.code(leaf.home, &.{svc});
            p.put(caller_pc, &.{ bl(caller_pc, callee_pc), addi(0, 0, 1), svc });
            p.put(callee_pc, &.{ s[0], s[1], s[2], s[3], s[4], addi(0, 16, 7), enc_ret });

            const LeafInit = struct {
                fn f(m: *Machine) void {
                    m.regs.x[17] = 100;
                    m.regs.x[16] = 0;
                    m.regs.x[0] = 0;
                }
            };
            // Warm past leaf-inlining first_passes (8) and verify lockstep + inlined leaf!
            for (0..16) |_| try lockstep(&p, caller_pc, LeafInit.f, &.{ 100, 3, 5 }, mach.EV_SYSCALL);
            try t.expectEqual(@as(u64, 108), p.m[0].regs.x[0]);
            const b = blockAt(p.m[0].cpu, caller_pc) orelse return error.TestUnexpectedResult;
            try t.expect(p.m[0].cpu.leaves(b).len >= 1);
        }
    };
}
