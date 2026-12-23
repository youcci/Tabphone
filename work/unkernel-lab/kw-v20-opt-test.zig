
// ---- Tabphone v20 unit & bit-exact lockstep tests (kw-v20-opt) ----

test "a64 jit v20: 2-way slot_ic hits alternating A/B targets and survives invalidation" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    // Caller at 0x10000 calls alternating targets in x1/x2 via BLR x3, looping 400 times.
    // Force region_max = 1 so caller and both callees live in separate pool slots.
    m.cpu.priv.jit.region_max = 1;
    m.cpu.priv.jit.grow_threshold = std.math.maxInt(u32);
    // 0x10000: cbz x0, +24 (0x10018); sub x0, x0, #1; tst x0, #1; csel x3, x1, x2, ne; blr x3; b -20 (0x10000); svc
    const caller = [_]u32{
        0xb400_00c0, // cbz x0, 0x10018
        0xd100_0400, // sub x0, x0, #1
        0xf240_001f, // tst x0, #1
        0x9a82_1023, // csel x3, x1, x2, ne
        0xd63f_0060, // blr x3
        0x17ff_fffb, // b 0x10000
        svc,
    };
    // Target A at 0x20000: add x4, x4, #3; ret
    const target_a = [_]u32{
        0x9100_0c84, // add x4, x4, #3
        0xd65f_03c0, // ret
    };
    // Target B at 0x30000: add x4, x4, #5; ret
    const target_b = [_]u32{
        0x9100_1484, // add x4, x4, #5
        0xd65f_03c0, // ret
    };
    m.code(0x10000, &caller);
    m.code(0x20000, &target_a);
    m.code(0x30000, &target_b);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 400;
    m.regs.x[1] = 0x20000;
    m.regs.x[2] = 0x30000;
    m.regs.x[4] = 0;
    // Run mid-loop budget so 0x10018 (svc) hasn't been entered yet; check both 2-way slot_ic ways!
    try t.expectEqual(@as(u32, mach.EV_BUDGET), m.run(1000));
    const b_caller = try m.cpu.lookupIn(tier.Blocks, 0x10000);
    if (b_caller.jx.st >= jc.compiled and m.cpu.priv.jit.chain) {
        const own: usize = @intCast(b_caller.jx.st & 0xffff);
        if (comptime @hasDecl(jc, "slot_ic_sets")) {
            const set_base = (own & (jc.slot_ic_sets - 1)) * 2;
            const p0 = m.cpu.priv.jit.slot_ic[set_base].pc;
            const p1 = m.cpu.priv.jit.slot_ic[set_base + 1].pc;
            try t.expect((p0 == 0x20000 and p1 == 0x30000) or (p0 == 0x30000 and p1 == 0x20000));
        } else {
            const p0 = m.cpu.priv.jit.slot_ic[own & (jc.slot_ic_n - 1)].pc;
            try t.expect(p0 == 0x20000 or p0 == 0x30000);
        }
    }
    // Finish remaining iterations to syscall and verify exact sum.
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100_000));
    try t.expectEqual(@as(u64, 200 * 3 + 200 * 5), m.regs.x[4]);

    // Rewrite Target B to add #11 and invalidate: must NOT execute stale Way 0/Way 1!
    const target_b2 = [_]u32{
        0x9100_2c84, // add x4, x4, #11
        0xd65f_03c0, // ret
    };
    @memcpy(m.at(0x30000)[0..8], std.mem.sliceAsBytes(&target_b2));
    _ = m.cpu.icInvalidate(0x30000);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 200;
    m.regs.x[4] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100_000));
    try t.expectEqual(@as(u64, 100 * 3 + 100 * 11), m.regs.x[4]);
}

test "a64 jit v20: FMULX, FRECPS, FRSQRTS + l_fp_st Cmp/Minmax/Cvtf/Cvtz match runRef bit-exact" {
    const prog = [_]u32{
        // Vector 4S: FMULX, FRECPS, FRSQRTS, FMAX, FCMEQ, FCMEQ #0, SCVTF, FCVTZS
        0x4e22_dc23, // fmulx v3.4s, v1.4s, v2.4s
        0x4e22_fc24, // frecps v4.4s, v1.4s, v2.4s
        0x4ea2_fc25, // frsqrts v5.4s, v1.4s, v2.4s
        0x4e22_f426, // fmax v6.4s, v1.4s, v2.4s
        0x4e22_e427, // fcmeq v7.4s, v1.4s, v2.4s
        0x4ea0_d828, // fcmeq v8.4s, v1.4s, #0.0
        0x4e21_d949, // scvtf v9.4s, v10.4s
        0x4ea1_b82b, // fcvtzs v11.4s, v1.4s
        // Indexed FMULX v12.4s, v1.4s, v2.s[1]
        0x6f82_902c, // fmulx v12.4s, v1.4s, v2.s[1]
        // Scalar S: FMULX, FRECPS, FRSQRTS, FMULX by elem
        0x5e22_dc2d, // fmulx s13, s1, s2
        0x5e22_fc2e, // frecps s14, s1, s2
        0x5ea2_fc2f, // frsqrts s15, s1, s2
        0x7f82_9030, // fmulx s16, s1, v2.s[1]
        // Vector 2D: FMULX, FRECPS, FRSQRTS
        0x4e62_dc31, // fmulx v17.2d, v1.2d, v2.2d
        0x4e62_fc32, // frecps v18.2d, v1.2d, v2.2d
        0x4ee2_fc33, // frsqrts v19.2d, v1.2d, v2.2d
        svc,
    };
    const cases = [_]struct { a: [4]u32, b: [4]u32, fpcr: u32, fpsr: u32 }{
        // Normal finite inputs, IXC already set (hot fast path)
        .{
            .a = .{ 0x3fc0_0000, 0x4040_0000, 0xbf40_0000, 0x4120_0000 }, // 1.5, 3.0, -0.75, 10.0
            .b = .{ 0x3f2a_aaab, 0x3eaa_aaab, 0x3f80_0000, 0x3d4c_cccd }, // ~0.6667, ~0.3333, 1.0, 0.05
            .fpcr = 0,
            .fpsr = c.FPSR_IXC,
        },
        // IXC == 0 (must raise exact FPSR flags)
        .{
            .a = .{ 0x3f80_0000, 0x4000_0000, 0x4040_0000, 0x3fc0_0000 },
            .b = .{ 0x3e99_999a, 0x3f00_0000, 0x3f33_3333, 0x4020_0000 },
            .fpcr = 0,
            .fpsr = 0,
        },
        // Edge cases: 0 * Inf (FMULX -> +-2.0, FRECPS -> +2.0, FRSQRTS -> +1.5), -0, subnormal, NaN
        .{
            .a = .{ 0x0000_0000, 0x8000_0000, 0x0000_0001, 0x7fc0_0001 },
            .b = .{ 0x7f80_0000, 0x7f80_0000, 0x0000_0002, 0x3f80_0000 },
            .fpcr = 0,
            .fpsr = c.FPSR_IXC,
        },
        // Non-RN rounding mode & FZ=1
        .{
            .a = .{ 0x0000_0005, 0x3fc0_0000, 0xc0a0_0000, 0x41a8_0000 },
            .b = .{ 0x3f80_0000, 0x3eaa_aaab, 0x3f00_0000, 0x3e4c_cccd },
            .fpcr = c.FPCR_FZ | (1 << c.FPCR_RMODE_SHIFT),
            .fpsr = 0,
        },
    };
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.code(0x10000, &prog);
    for (cases) |cs| {
        m.regs = std.mem.zeroes(@TypeOf(m.regs));
        m.regs.pc = 0x10000;
        m.regs.fpcr = cs.fpcr;
        m.regs.fpsr = cs.fpsr;
        m.regs.v[1] = @bitCast(cs.a);
        m.regs.v[2] = @bitCast(cs.b);
        m.regs.v[10] = @bitCast([4]i32{ 0, 16777217, -123456789, 42 });
        const saved = m.regs;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.runRef(1000));
        const expected = m.regs;
        // Run twice so second run executes JIT-compiled path (threshold=1 in Machine)
        for (0..2) |_| {
            m.regs = saved;
            try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1000));
            try t.expectEqual(expected.v, m.regs.v);
            try t.expectEqual(expected.fpsr, m.regs.fpsr);
        }
    }
}

test "a64 jit v20: stride-4 self-loop poll preserves exact budget, IRQ, and code_epoch" {
    if (!jc.enabled) return error.SkipZigTest;
    // 4-instruction self-loop (ninsn == 4 -> uses stride-4 poll coalescing)
    const loop4 = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x9100_0821, // add x1, x1, #2
        0x9100_0c42, // add x2, x2, #3
        b(0x1000c, 0x10000), // b 0x10000
    };
    // 1) Exact budget retirement across odd/even/stride-boundary budgets
    for ([_]u64{ 1, 3, 4, 5, 12, 16, 17, 999, 1000, 1003 }) |budget| {
        var m = try Machine.init(t.allocator);
        defer m.deinit();
        m.code(0x10000, &loop4);
        m.regs.pc = 0x10000;
        try t.expectEqual(@as(u32, mach.EV_BUDGET), m.run(budget));
        try t.expectEqual(budget, m.cpu.icount);
        const full_iters = budget / 4;
        const rem = budget % 4;
        try t.expectEqual(full_iters + @intFromBool(rem >= 1), m.regs.x[0]);
        try t.expectEqual((full_iters + @intFromBool(rem >= 2)) * 2, m.regs.x[1]);
        try t.expectEqual((full_iters + @intFromBool(rem >= 3)) * 3, m.regs.x[2]);
    }
    // 2) Pending IRQ is delivered within <= 4 iterations (<= 16 instructions)
    {
        var m = try Machine.init(t.allocator);
        defer m.deinit();
        var irq: u32 = 0;
        m.cpu.irq_pending = &irq;
        m.code(0x10000, &loop4);
        hook = .{ .irq = &irq };
        defer hook = .{};
        try t.expectEqual(@as(u32, mach.EV_INTERRUPT), m.run(100_000));
        try t.expect(m.cpu.icount >= 4 and m.cpu.icount <= 16);
        try t.expectEqual(@as(u64, 0x10000), m.regs.pc);
    }
    // 3) Changed code_epoch is observed promptly (entries >= 60 on 1000-insn budget = 250 iters / 4)
    {
        var m = try Machine.init(t.allocator);
        defer m.deinit();
        m.code(0x10000, &loop4);
        var fake: u64 = m.cpu.priv.a64.seen_epoch +% 1;
        m.cpu.priv.a64.epoch_ptr = @intFromPtr(&fake);
        try t.expectEqual(@as(u32, mach.EV_BUDGET), m.run(1000));
        try t.expectEqual(@as(u64, 1000), m.cpu.icount);
        try t.expect(jitStats(&m).entries >= 60);
    }
}

test "a64 jit v20: page-scoped global_val_buckets isolates unrelated pages while catching SMC" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const prog_a = [_]u32{ 0x9100_0400, svc }; // add x0, x0, #1; svc
    const prog_b = [_]u32{ 0x9100_0800, svc }; // add x0, x0, #2; svc
    m.code(0x10000, &prog_a);
    m.code(0x20000, &prog_b);

    m.regs.pc = 0x10000;
    m.regs.x[0] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1000));
    try t.expectEqual(@as(u64, 1), m.regs.x[0]);

    m.regs.pc = 0x20000;
    m.regs.x[0] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1000));
    try t.expectEqual(@as(u64, 2), m.regs.x[0]);

    const b_a = try m.cpu.lookupIn(tier.Blocks, 0x10000);
    const b_b = try m.cpu.lookupIn(tier.Blocks, 0x20000);
    const host_a = b_a.host & ~@as(u64, 4095);
    const host_b = b_b.host & ~@as(u64, 4095);
    const ve_a0 = m.cpu.currentValEpoch(host_a);
    const ve_b0 = m.cpu.currentValEpoch(host_b);

    // Page-scoped global bump on page B must NOT disturb page A's val_epoch bucket!
    kwemu.bumpGlobalTlbPage(host_b);
    if (kwemu.Cpu.valBucket(host_a) != kwemu.Cpu.valBucket(host_b)) {
        try t.expectEqual(ve_a0, m.cpu.currentValEpoch(host_a));
    }
    try t.expect(m.cpu.currentValEpoch(host_b) != ve_b0);

    // Rewriting page B + bumpGlobalTlbPage + setPgdSwitch MUST catch modified instructions on B!
    const prog_b2 = [_]u32{ 0x9100_2400, svc }; // add x0, x0, #9; svc
    @memcpy(m.at(0x20000)[0..8], std.mem.sliceAsBytes(&prog_b2));
    kwemu.bumpGlobalTlbPage(host_b);
    kwemu.setPgdSwitch(m.cpu, m.cpu.pgd);
    m.regs.pc = 0x20000;
    m.regs.x[0] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1000));
    try t.expectEqual(@as(u64, 9), m.regs.x[0]);
}

test "a64 jit v20: FCVTL/FCVTL2 (4H->4S) and FCVTN/FCVTN2 (4S->4H) + exact-zero FMUL/FADD match runRef bit-exactly" {
    const fcvtl_v2_v0: u32 = 0x0e21_7802; // fcvtl v2.4s, v0.4h
    const fcvtl2_v3_v0: u32 = 0x4e21_7803; // fcvtl2 v3.4s, v0.8h
    const fcvtn_v4_v1: u32 = 0x0e21_6824; // fcvtn v4.4h, v1.4s
    const fcvtn2_v4_v2: u32 = 0x4e21_6844; // fcvtn2 v4.8h, v2.4s
    const fmul_v5_v1_v6: u32 = 0x6e26_dc25; // fmul v5.4s, v1.4s, v6.4s
    const fadd_v7_v5_v6: u32 = 0x4e26_d4a7; // fadd v7.4s, v5.4s, v6.4s

    const prog = [_]u32{
        fcvtl_v2_v0,
        fcvtl2_v3_v0,
        fcvtn_v4_v1,
        fcvtn2_v4_v2,
        fmul_v5_v1_v6,
        fadd_v7_v5_v6,
        svc,
    };

    const Case = struct {
        v0: [8]u16,
        v1: [4]u32,
        v6: [4]u32,
        fpcr: u32,
        fpsr: u32,
    };
    const cases = [_]Case{
        // 1. Normal + +-0.0 + exact & ties-to-even boundaries + IXC=0
        .{
            .v0 = .{ 0x0000, 0x8000, 0x0400, 0x3c00, 0xbc00, 0x4000, 0x7bff, 0xfbff },
            .v1 = .{ 0x3f80_1000, 0x3f80_1001, 0x3f80_3000, 0x477f_efff }, // ties-to-even + max normal
            .v6 = .{ 0x0000_0000, 0x8000_0000, 0x0000_0000, 0x0000_0000 }, // exact-zero FMUL with IXC=0!
            .fpcr = 0,
            .fpsr = 0,
        },
        // 2. Exact FCVTN (IXC must stay 0!)
        .{
            .v0 = .{ 0x3c00, 0x4000, 0x4200, 0x4400, 0x0000, 0x8000, 0x0400, 0x7bff },
            .v1 = .{ 0x3f80_0000, 0x3880_0000, 0x8000_0000, 0x477f_e000 },
            .v6 = .{ 0x0000_0000, 0x0000_0000, 0x0000_0000, 0x0000_0000 },
            .fpcr = 0,
            .fpsr = 0,
        },
        // 3. Overflow boundary 0x477ff000 + subnormal f16 + Inf + NaN (must hit slow fallback bit-exactly!)
        .{
            .v0 = .{ 0x0001, 0x03ff, 0x7c00, 0x7e01, 0xfc00, 0x7c01, 0x8001, 0x3c00 },
            .v1 = .{ 0x477f_f000, 0x387f_ffff, 0x7f80_0000, 0x7fc0_1234 },
            .v6 = .{ 0x3f80_0000, 0xbf80_0000, 0x0000_0000, 0x4000_0000 },
            .fpcr = 0,
            .fpsr = 0,
        },
        // 4. Non-default FPCR: AHP=1 (bit 26)
        .{
            .v0 = .{ 0x0400, 0x3c00, 0x7c00, 0x7fff, 0x8000, 0xfbff, 0xfc00, 0xffff },
            .v1 = .{ 0x3f80_0000, 0x4780_0000, 0x47ff_e000, 0x7f80_0000 },
            .v6 = .{ 0x3f00_0000, 0x3f00_0000, 0x3f00_0000, 0x3f00_0000 },
            .fpcr = 1 << 26,
            .fpsr = 0,
        },
        // 5. Non-RN rounding mode (RP, RMode=1) + IXC=1
        .{
            .v0 = .{ 0x0400, 0x3c00, 0x4000, 0x7bff, 0xbc00, 0xc000, 0x8000, 0x0000 },
            .v1 = .{ 0x3f80_0001, 0xbf80_0001, 0x3880_0001, 0x477f_e001 },
            .v6 = .{ 0x3f80_0000, 0x3f80_0000, 0x3f80_0000, 0x3f80_0000 },
            .fpcr = 1 << 22,
            .fpsr = 1 << 4,
        },
    };

    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.code(0x10000, &prog);
    for (cases) |cs| {
        m.regs = std.mem.zeroes(@TypeOf(m.regs));
        m.regs.pc = 0x10000;
        m.regs.v[0] = @bitCast(cs.v0);
        m.regs.v[1] = @bitCast(cs.v1);
        m.regs.v[4] = 0xdead_beef_cafe_babe_0123_4567_89ab_cdef;
        m.regs.v[6] = @bitCast(cs.v6);
        m.regs.fpcr = cs.fpcr;
        m.regs.fpsr = cs.fpsr;
        const saved = m.regs;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.runRef(1000));
        const expected = m.regs;
        for (0..2) |_| {
            m.regs = saved;
            try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1000));
            for (0..8) |r| try t.expectEqual(expected.v[r], m.regs.v[r]);
            try t.expectEqual(expected.fpsr, m.regs.fpsr);
        }
    }
}
