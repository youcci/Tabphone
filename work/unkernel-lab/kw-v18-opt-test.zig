// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v18 JIT tests:
//   1. DAG Superblock Cluster Coalescing + sound v2 prologueWithSkip (including checked-entry bailout)
//   2. Zero-Stall In-Place exit_grow (compile_keep_live + live_slots exactness)
//   3. Slim chainOut + 2-way polymorphic slot_ic/slot_ic2 + jitChainSlow + slot_gen invalidation
//   4. Exact inline FP16 subnormal widening (FCVTL/FCVTL2, .4H/.8H FP16, scalar FCVT S/D<-H)

test "a64 jit: v18 DAG superblock coalescing and sound v2 prologueWithSkip match reference" {
    // 4-block acyclic diamond (entry -> fast/slow via CBZ -> merge -> SVC) where
    // entry overwrites x4 before read; verify every budget 1..25 (stopping inside
    // any block or checked entry!) preserves untouched registers bit-for-bit.
    var budgets: [26]u64 = undefined;
    for (0..24) |i| budgets[i] = i + 1;
    budgets[24] = 100;
    budgets[25] = 1000;
    for ([_]u64{ 0, 1 }) |branch_sel| for (budgets) |budget| {
        var ms: [2]Machine = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
        defer for (&ms) |*m| m.deinit();
        for (&ms) |*m| {
            // 0x10000: movz x4, #7; cbz x0, 0x10020 (slow); b 0x10010 (fast)
            m.code(0x10000, &.{
                0xd280_00e4, // movz x4, #7
                0xb400_00e0, // cbz x0, +28 (0x10020)
                b(0x10008, 0x10010),
            });
            // 0x10010 (fast): add x4, x4, #10; add x5, x4, x1; b 0x10030
            m.code(0x10010, &.{
                0x9100_2884, // add x4, x4, #10
                0x8b01_0085, // add x5, x4, x1
                b(0x10018, 0x10030),
            });
            // 0x10020 (slow): add x4, x4, #20; sub x5, x4, x1; b 0x10030
            m.code(0x10020, &.{
                0x9100_5084, // add x4, x4, #20
                0xcb01_0085, // sub x5, x4, x1
                b(0x10028, 0x10030),
            });
            // 0x10030 (merge): add x6, x5, x4; svc #0
            m.code(0x10030, &.{
                0x8b04_00a6, // add x6, x5, x4
                mach.svc0,
            });
            m.regs.x[0] = branch_sel;
            m.regs.x[1] = 3;
            m.regs.x[4] = 0xdead_beef_cafe_1234;
            m.regs.x[5] = 0x1122_3344_5566_7788;
            m.regs.x[6] = 0x99aa_bbcc_ddee_ff00;
            m.regs.pc = 0x10000;
            if (jc.enabled) m.cpu.priv.jit.threshold = 1;
        }
        const kt = ms[0].run(budget);
        const kr = ms[1].runRef(budget);
        try t.expectEqual(kr, kt);
        try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
        try t.expect(std.mem.eql(u8, std.mem.asBytes(&ms[0].regs), std.mem.asBytes(&ms[1].regs)));
    };
}

test "a64 jit: v18 keep_live exit_grow upgrades slot in place without freeSlot or slot leak" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    var mref = try Machine.init(t.allocator);
    defer mref.deinit();
    for ([_]*Machine{ &m, &mref }) |mp| {
        mp.code(0x10000, &.{
            0x9100_0400, // add x0, x0, #1
            b(0x10004, 0x20000),
        });
        mp.code(0x20000, &.{
            0x9100_0821, // add x1, x1, #2
            b(0x20004, 0x10000),
        });
        mp.regs.x[0] = 0;
        mp.regs.x[1] = 0;
        mp.regs.pc = 0x10000;
    }
    // Threshold = 1 compiles 0x10000 alone before 0x20000 is decoded, so 0x20000
    // gets its own slot and subsequent cross-slot exits trigger in-place keep_live exit_grow!
    m.cpu.priv.jit.threshold = 1;
    m.cpu.priv.jit.grow_threshold = 2;

    try t.expectEqual(mref.runRef(4000), m.run(4000));
    try t.expectEqual(mref.regs.x[0], m.regs.x[0]);
    try t.expectEqual(mref.regs.x[1], m.regs.x[1]);
    try t.expectEqual(mref.cpu.icount, m.cpu.icount);
    const st = &m.cpu.priv.jit;
    try t.expect(st.exit_grows >= 1);
    // In-place keep_live exit_grow must NOT call freeSlot during normal growth!
    try t.expectEqual(@as(u64, 0), st.frees);
    // Exact live_slots count matches actual occupied pool slots.
    var occ: u32 = 0;
    for (st.owner) |o| if (o != 0) { occ += 1; };
    try t.expectEqual(occ, st.live_slots);
    try t.expect(occ >= 2);
}

test "a64 jit: v18 inline chainOut indirect dispatch and slot_gen SMC invalidation" {
    if (!jc.enabled) return error.SkipZigTest;
    // Indirect dispatcher at 0x10000 alternates between two compiled targets on
    // separate pages (0x20000 and 0x30000) via BR x2 -> verifies inline chainOut
    // + chain_cache/slot_ic + immediate SMC invalidation via icInvalidate/slot_gen.
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    var mref = try Machine.init(t.allocator);
    defer mref.deinit();
    for ([_]*Machine{ &m, &mref }) |mp| {
        // 0x10000: >24 ops so leafCandidate keeps it as its own dispatcher slot.
        var disp: [26]u32 = undefined;
        for (0..20) |k| disp[k] = 0x9100_04a5; // add x5, x5, #1
        disp[20] = 0xd240_0063; // eor x3, x3, #1
        disp[21] = 0xd2a0_0042; // movz x2, #0x2, lsl #16 (0x20000)
        disp[22] = 0xd2a0_0064; // movz x4, #0x3, lsl #16 (0x30000)
        disp[23] = 0xf100_007f; // cmp x3, #0
        disp[24] = 0x9a84_0042; // csel x2, x2, x4, eq
        disp[25] = 0xd61f_0040; // br x2
        mp.code(0x10000, &disp);
        mp.code(0x20000, &.{
            0x9100_0c00, // add x0, x0, #3
            b(0x20004, 0x10000),
        });
        mp.code(0x30000, &.{
            0x9100_1421, // add x1, x1, #5
            b(0x30004, 0x10000),
        });
        mp.regs.pc = 0x10000;
    }
    m.cpu.priv.jit.threshold = 1;
    m.cpu.priv.jit.grow_threshold = std.math.maxInt(u32);

    try t.expectEqual(mref.runRef(200), m.run(200));
    jc.invalidateChain(m.cpu);
    try t.expectEqual(mref.runRef(3800), m.run(3800));
    try t.expectEqual(mref.regs.x[0], m.regs.x[0]);
    try t.expectEqual(mref.regs.x[1], m.regs.x[1]);
    try t.expectEqual(mref.regs.x[3], m.regs.x[3]);
    try t.expectEqual(mref.cpu.icount, m.cpu.icount);

    if (m.cpu.priv.jit.chain) {
        const st = &m.cpu.priv.jit;
        var saw_cached = false;
        for (0..jc.slot_ic_n) |si| {
            const p1 = st.slot_ic[si].pc;
            if (p1 == 0x20000 or p1 == 0x30000) {
                saw_cached = true;
                break;
            }
        }
        try t.expect(saw_cached);
    }

    // Rewrite 0x20000 to add #100 instead of #3 and verify immediate SMC coherence!
    for ([_]*Machine{ &m, &mref }) |mp| {
        mp.code(0x20000, &.{
            0x9101_9000, // add x0, x0, #100
            b(0x20004, 0x10000),
        });
        _ = mp.cpu.icInvalidate(0x20000);
    }
    try t.expectEqual(mref.runRef(1000), m.run(1000));
    try t.expectEqual(mref.regs.x[0], m.regs.x[0]);
    try t.expectEqual(mref.regs.x[1], m.regs.x[1]);
}

test "a64 jit: v18 inline FP16 subnormal FCVTL/FCVTL2, .4H/.8H arith, and scalar FCVT match reference" {
    const fa = @import("../fparith.zig");
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    if (jc.enabled) m.cpu.priv.jit.threshold = 1;

    // 1. Vector FCVTL / FCVTL2 (4H->4S) + scalar FCVT S<-H and D<-H across subnormals, +-0, normals, all FPCR modes
    const cvt_prog = [_]u32{
        0x0e21_7801, // fcvtl  v1.4s, v0.4h
        0x4e21_7802, // fcvtl2 v2.4s, v0.8h
        0x1ee2_4003, // fcvt   s3, h0
        0x1ee2_c004, // fcvt   d4, h0
        mach.svc0,
    };
    m.code(0x16000, &cvt_prog);

    const h_vecs = [_][8]u16{
        // All subnormals (positive & negative: min, mid, max)
        .{ 0x0001, 0x0002, 0x0200, 0x03ff, 0x8001, 0x80ab, 0x8200, 0x83ff },
        // Mixed zeros, subnormals, min normal, 1.0, max normal
        .{ 0x0000, 0x8000, 0x0001, 0x0400, 0x3c00, 0x83ff, 0x7bff, 0xfbff },
        // Subnormal + Inf + NaN (forces fallback cleanly)
        .{ 0x0001, 0x7c00, 0x7e01, 0x83ff, 0xfc00, 0x0000, 0x03ff, 0x3c00 },
    };

    for (h_vecs) |hv| {
        for ([_]u32{ 0, c.FPCR_FZ, c.FPCR_FZ16, c.FPCR_AHP, 1 << c.FPCR_RMODE_SHIFT }) |fc| {
            for (0..3) |_| {
                m.regs.fpcr = fc;
                m.regs.fpsr = 0;
                m.regs.v[0] = c.fromLanes(u16, hv);
                m.regs.pc = 0x16000;
                try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(40));

                var fl: u32 = 0;
                const rm = fa.fpcrRounding(fc);
                var e1: [4]u32 = undefined;
                var e2: [4]u32 = undefined;
                for (0..4) |k| e1[k] = fa.convert(u32, u16, hv[k], rm, fc, &fl);
                for (0..4) |k| e2[k] = fa.convert(u32, u16, hv[4 + k], rm, fc, &fl);
                const e3 = fa.convert(u32, u16, hv[0], rm, fc, &fl);
                const e4 = fa.convert(u64, u16, hv[0], rm, fc, &fl);
                try t.expectEqual(c.fromLanes(u32, e1), m.regs.v[1]);
                try t.expectEqual(c.fromLanes(u32, e2), m.regs.v[2]);
                try t.expectEqual(@as(u128, e3), m.regs.v[3]);
                try t.expectEqual(@as(u128, e4), m.regs.v[4]);
                try t.expectEqual(fl, m.regs.fpsr);
            }
        }
    }

    // 2. Vector .8H FP16 arithmetic + scalar FP16 arithmetic with subnormal inputs
    const a16_prog = [_]u32{
        0x4e41_1402, // fadd v2.8h, v0.8h, v1.8h
        0x4ec1_1403, // fsub v3.8h, v0.8h, v1.8h
        0x6e41_1c04, // fmul v4.8h, v0.8h, v1.8h
        0x6e41_3c05, // fdiv v5.8h, v0.8h, v1.8h
        0x1ee1_2806, // fadd h6, h0, h1
        0x1ee1_0807, // fmul h7, h0, h1
        mach.svc0,
    };
    m.code(0x17000, &a16_prog);
    const a16 = [8]u16{ 0x0001, 0x03ff, 0x8001, 0x83ff, 0x0400, 0x3c00, 0x0100, 0x0255 };
    const b16 = [8]u16{ 0x3c00, 0x3c00, 0x4000, 0x3800, 0x0200, 0x0001, 0x4800, 0x4400 };
    for ([_]u32{ 0, c.FPCR_FZ16 }) |fc| {
        for ([_]u32{ 0, c.FPSR_IXC }) |init_fpsr| {
            for (0..3) |_| {
                m.regs.fpcr = fc;
                m.regs.fpsr = init_fpsr;
                m.regs.v[0] = c.fromLanes(u16, a16);
                m.regs.v[1] = c.fromLanes(u16, b16);
                m.regs.pc = 0x17000;
                try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(40));

                var fl: u32 = init_fpsr;
                var e2: [8]u16 = undefined;
                var e3: [8]u16 = undefined;
                var e4: [8]u16 = undefined;
                var e5: [8]u16 = undefined;
                for (0..8) |k| e2[k] = fa.add(u16, a16[k], b16[k], fc, &fl);
                for (0..8) |k| e3[k] = fa.sub(u16, a16[k], b16[k], fc, &fl);
                for (0..8) |k| e4[k] = fa.mul(u16, a16[k], b16[k], fc, &fl);
                for (0..8) |k| e5[k] = fa.div(u16, a16[k], b16[k], fc, &fl);
                const e6 = fa.add(u16, a16[0], b16[0], fc, &fl);
                const e7 = fa.mul(u16, a16[0], b16[0], fc, &fl);
                try t.expectEqual(c.fromLanes(u16, e2), m.regs.v[2]);
                try t.expectEqual(c.fromLanes(u16, e3), m.regs.v[3]);
                try t.expectEqual(c.fromLanes(u16, e4), m.regs.v[4]);
                try t.expectEqual(c.fromLanes(u16, e5), m.regs.v[5]);
                try t.expectEqual(@as(u128, e6), m.regs.v[6]);
                try t.expectEqual(@as(u128, e7), m.regs.v[7]);
                try t.expectEqual(fl, m.regs.fpsr);
            }
        }
    }
}
