// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 v3: FEAT_LRCPC, FEAT_JSCVT, FEAT_PAuth (keys off and on), inline sysregs and DC CVAU" {
    const run_mod = @import("../run.zig");
    const br_mod = @import("../branch.zig");

    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.mapData(0x20000, 1);

    // 1. ID_AA64ISAR1_EL1 reflects APA=1, JSCVT=1, LRCPC=1, GPA=1 when enabled
    const mrs_isar1: u32 = 0xd538_0620; // mrs x0, id_aa64isar1_el1
    m.code(0x10000, &.{ mrs_isar1, mach.svc0 });
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, (1 << 4) | (1 << 12) | (1 << 20) | (1 << 24)), m.regs.x[0]);

    // 2. FEAT_LRCPC: LDAPR, LDAPRH, LDAPRB (interpreter + JIT)
    if (jc.enabled) m.cpu.priv.jit.threshold = 1;
    std.mem.writeInt(u64, m.at(0x20000)[0..8], 0x1122_3344_5566_7788, .little);
    m.regs.x[1] = 0x20000;
    m.code(0x11000, &.{
        0xf8bf_c022, // ldapr x2, [x1]
        0xb8bf_c023, // ldapr w3, [x1]
        0x78bf_c024, // ldaprh w4, [x1]
        0x38bf_c025, // ldaprb w5, [x1]
        mach.svc0,
    });
    for (0..4) |_| {
        m.regs.pc = 0x11000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        try t.expectEqual(@as(u64, 0x1122_3344_5566_7788), m.regs.x[2]);
        try t.expectEqual(@as(u64, 0x5566_7788), m.regs.x[3]);
        try t.expectEqual(@as(u64, 0x7788), m.regs.x[4]);
        try t.expectEqual(@as(u64, 0x88), m.regs.x[5]);
    }
    // Disabled -> ILLEGAL
    _ = run_mod.setIsa(m.cpu, c.implemented & ~c.featureBit(.lrcpc));
    m.code(0x12000, &.{0xf8bf_c022});
    try t.expectEqual(@as(u32, mach.EV_ILLEGAL), m.run(10));
    _ = run_mod.setIsa(m.cpu, c.implemented);

    // 3. FEAT_JSCVT: FJCVTZS Wd, Dn (exact int, fractional, -0.0, NaN, out-of-range mod 2^32)
    const fj_cases = [_]struct { bits: u64, res: u32, z: bool }{
        .{ .bits = @bitCast(@as(f64, 0.0)), .res = 0, .z = true },
        .{ .bits = @bitCast(@as(f64, -0.0)), .res = 0, .z = false },
        .{ .bits = @bitCast(@as(f64, 42.0)), .res = 42, .z = true },
        .{ .bits = @bitCast(@as(f64, -123.0)), .res = @bitCast(@as(i32, -123)), .z = true },
        .{ .bits = @bitCast(@as(f64, 42.5)), .res = 42, .z = false },
        .{ .bits = @bitCast(@as(f64, 4294967297.0)), .res = 1, .z = false }, // 2^32 + 1 mod 2^32
        .{ .bits = 0x7ff8_0000_0000_0000, .res = 0, .z = false }, // NaN
    };
    m.code(0x13000, &.{ 0x1e7e_0000, mach.svc0 }); // fjcvtzs w0, d0
    for (fj_cases) |cs| {
        m.regs.v[0] = cs.bits;
        m.regs.fpsr = 0;
        m.regs.pc = 0x13000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(10));
        try t.expectEqual(@as(u64, cs.res), m.regs.x[0]);
        try t.expectEqual(if (cs.z) c.Z else @as(u32, 0), m.regs.nzcv);
    }
    _ = run_mod.setIsa(m.cpu, c.implemented & ~c.featureBit(.jscvt));
    m.code(0x14000, &.{0x1e7e_0000});
    try t.expectEqual(@as(u32, mach.EV_ILLEGAL), m.run(10));
    _ = run_mod.setIsa(m.cpu, c.implemented);

    // 4. FEAT_PAuth with keys disabled (pac_enabled = 0): JIT-compiled fast path + RETAB/BLRAAZ chaining
    // Place UDF #0 (0x0000_0000) right after RETAB and BLRAAZ so falling through to synthetic .goto traps!
    run_mod.setPacKeys(m.cpu, 0, null);
    std.mem.writeInt(u64, m.at(0x20000)[16..24], 0xdead_beef_cafe_babe, .little);
    m.code(0x15000, &.{
        0xd503_237f, // pacibsp
        0xdac1_0022, // pacia x2, x1 (disabled -> untouched)
        0xdac1_43e2, // xpaci x2 -> clears 63..48
        0xdac1_47e3, // xpacd x3 -> preserves TBI 0xab, clears 54..48
        0xf820_2424, // ldraa x4, [x1, #16]
        0xd503_23ff, // autibsp
        0xd65f_0fff, // retab -> jumps to x30 (0x16000)
        0x0000_0000, // udf #0 (must NOT be reached)
    });
    m.code(0x16000, &.{
        0xd63f_08df, // blraaz x6 -> sets x30 = 0x16004, jumps to x6 (0x1b000)
        0x0000_0000, // udf #0 (must NOT be reached)
    });
    m.code(0x1b000, &.{mach.svc0});
    for (0..8) |_| {
        m.regs.x[1] = 0x20000;
        m.regs.x[2] = 0x1234_0000_0000_5678;
        m.regs.x[3] = 0xab34_0000_0000_5678;
        m.regs.x[6] = 0x1b000;
        m.regs.x[30] = 0x16000;
        m.regs.pc = 0x15000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(40));
        try t.expectEqual(@as(u64, 0x0000_0000_0000_5678), m.regs.x[2]);
        try t.expectEqual(@as(u64, 0xab00_0000_0000_5678), m.regs.x[3]);
        try t.expectEqual(@as(u64, 0xdead_beef_cafe_babe), m.regs.x[4]);
        try t.expectEqual(@as(u64, 0x16004), m.regs.x[30]);
        try t.expectEqual(@as(u64, 0x1b004), m.regs.pc);
    }

    // 5. FEAT_PAuth with keys enabled (pac_enabled = 0xf) + PACGA (always active with APGAKey)
    const keys = [10]u64{
        0x0123_4567_89ab_cdef, 0xfedc_ba98_7654_3210,
        0x1111_2222_3333_4444, 0x5555_6666_7777_8888,
        0xaaaa_bbbb_cccc_dddd, 0xeeee_ffff_0000_1111,
        0x9999_8888_7777_6666, 0x5555_4444_3333_2222,
        0x1357_9bdf_0246_8ace, 0xfdb9_7531_eca8_6420,
    };
    run_mod.setPacKeys(m.cpu, 0, &keys); // address keys off, APGAKey loaded
    m.regs.x[1] = 0x0123_4567_89ab_cdef;
    m.regs.x[2] = 0xfedc_ba98_7654_3210;
    m.regs.sp = 0x20ff0;
    m.code(0x1c000, &.{
        0x9ac2_3028, // pacga x8, x1, x2
        0x9adf_3029, // pacga x9, x1, sp
        mach.svc0,
    });
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, 0), m.regs.x[8] & 0xffff_ffff);
    try t.expect(m.regs.x[8] != 0);
    try t.expectEqual(@as(u64, 0), m.regs.x[9] & 0xffff_ffff);
    try t.expect(m.regs.x[9] != m.regs.x[8]);

    run_mod.setPacKeys(m.cpu, 0xf, &keys);
    m.regs.sp = 0x20ff0;
    m.code(0x17000, &.{
        0xd503_237f, // pacibsp (signs x30 with IB key + sp)
        0xaa1e_03e5, // mov x5, x30 (capture signed pointer)
        0xd65f_0fff, // retab (authenticates x30 with IB key + sp -> 0x18000)
    });
    m.code(0x18000, &.{mach.svc0});
    for (0..4) |_| {
        m.regs.x[30] = 0x18000;
        m.regs.pc = 0x17000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        try t.expect((m.regs.x[5] & 0xff7f_0000_0000_0000) != 0); // genuinely signed!
        try t.expectEqual(@as(u64, 0x18004), m.regs.pc); // authenticated and returned cleanly!
    }

    // Tampered pointer fails authentication (sets error code bits 54..53, faults on fetch)
    m.regs.x[30] = m.regs.x[5] ^ (@as(u64, 1) << 50);
    m.code(0x19000, &.{0xd65f_0fff}); // retab
    try t.expectEqual(@as(u32, mach.EV_FAULT), m.run(10));
    run_mod.setPacKeys(m.cpu, 0, null);

    // 6. Inline MSR NZCV, MRS CNTFRQ/CTR/CNTVCT_EL0, DC CVAU bit-exact against reference (interpreter + JIT)
    m.regs.x[1] = 0x20000;
    m.regs.x[2] = 0xa000_0000; // N|C
    m.code(0x1a000, &.{
        0xd51b_4202, // msr nzcv, x2
        0xd53b_4203, // mrs x3, nzcv
        0xd53b_e004, // mrs x4, cntfrq_el0
        0xd53b_0025, // mrs x5, ctr_el0
        0xd53b_e046, // mrs x6, cntvct_el0 (at k = 4)
        0xd50b_7b21, // dc cvau, x1
        0xd53b_e047, // mrs x7, cntvct_el0 (at k = 6 -> x6 + 2)
        mach.svc0,
    });
    for (0..4) |_| {
        const before_ic = m.cpu.icount;
        m.regs.pc = 0x1a000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(30));
        try t.expectEqual(@as(u64, 0xa000_0000), m.regs.x[3]);
        try t.expectEqual(br_mod.cntfrq, m.regs.x[4]);
        try t.expectEqual(br_mod.ctr, m.regs.x[5]);
        try t.expectEqual(before_ic + 4, m.regs.x[6]);
        try t.expectEqual(before_ic + 6, m.regs.x[7]);
    }
}
