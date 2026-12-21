// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v13 ARM64 cold-interpreter + warm-tier JIT unit & lockstep tests:
// 1. opexec.zig local register R/W D-TLB cache + fast ldrV across page crossings,
//    pair/Q accesses, SMC code-page store invalidation, and exact page faults.
// 2. Warm-tier compact region cap + automatic compile-budget throttle guard.

test "a64 opexec: v13 local R/W D-TLB cache and fast ldrV exactness across pages and SMC" {
    // Runs strictly interpreted (high threshold) and compares bit-for-bit against runRef.
    const prog = [_]u32{
        0xf900_0020, // str x0, [x1]
        0xf900_0422, // str x2, [x1, #8]
        0xf940_0023, // ldr x3, [x1]          (read same page)
        0xf940_0424, // ldr x4, [x1, #8]      (r_vpn hit)
        0xa901_1023, // stp x3, x4, [x1, #16] (w_vpn hit)
        0xa941_1c25, // ldp x5, x7, [x1, #16] (r_vpn hit)
        0xfd40_0820, // ldr d0, [x1, #16]     (fast ldrV hit)
        0xbd40_1421, // ldr s1, [x1, #20]     (fast ldrV hit)
        0x3dc0_0422, // ldr q2, [x1, #16]     (ld2 r_vpn hit)
        0x3d80_0822, // str q2, [x1, #32]     (stN w_vpn hit)
        0xf900_0045, // str x5, [x6]          (page switch write)
        0xf940_0048, // ldr x8, [x6]          (page switch read)
        0x8b08_00e0, // add x0, x7, x8
        svc,
    };

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        if (jc.enabled) jc.setThreshold(m.cpu, 1_000_000);
        m.mapData(0x40000, 3);
        m.code(0x10000, &prog);
    }

    const offsets = [_]struct { x1: u64, x6: u64 }{
        .{ .x1 = 0x40100, .x6 = 0x41100 }, // clean in-page
        .{ .x1 = 0x40fe0, .x6 = 0x41ff8 }, // straddles 0x40fff -> 0x41000 on +32 store!
        .{ .x1 = 0x40ff4, .x6 = 0x41ffc }, // unaligned cross-page straddle!
    };

    for (offsets) |tc| {
        for (&ms) |*m| {
            m.regs.pc = 0x10000;
            m.regs.x[0] = 0x1122_3344_5566_7788;
            m.regs.x[1] = tc.x1;
            m.regs.x[2] = 0x99aa_bbcc_ddee_ff01;
            m.regs.x[6] = tc.x6;
        }
        const ei = ms[0].run(10_000);
        const er = ms[1].runRef(10_000);
        try t.expectEqual(er, ei);
        try t.expectEqualSlices(u8, std.mem.asBytes(&ms[1].regs), std.mem.asBytes(&ms[0].regs));
        for ([_]u64{ 0x40000, 0x41000, 0x42000 }) |pg| {
            try t.expectEqualSlices(u8, ms[1].at(pg)[0..4096], ms[0].at(pg)[0..4096]);
        }
    }
}

test "a64 opexec: v13 SMC detection stays exact with local write cache" {
    // Store to a normal page (populates w_vpn), then self-modify the next instruction on code page.
    const prog = [_]u32{
        0xf900_0020, // str x0, [x1]       (normal data page -> populates w_vpn)
        0xb900_0043, // str w3, [x2]       (overwrites add x0,#1 with add x0,#9 on code page!)
        0x9100_0400, // add x0, x0, #1     (patched in-place to add x0, x0, #9)
        svc,
    };

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        if (jc.enabled) jc.setThreshold(m.cpu, 1_000_000);
        m.mapData(0x40000, 1);
        const pf = m.frame();
        m.map(0x10000, pf, 2 | 4 | 8); // R | W | X
        for (prog, 0..) |insn, idx| std.mem.writeInt(u32, m.at(0x10000 + idx * 4)[0..4], insn, .little);
        m.regs.pc = 0x10000;
        m.regs.x[0] = 10;
        m.regs.x[1] = 0x40100;
        m.regs.x[2] = 0x10008;
        m.regs.x[3] = 0x9100_2400; // add x0, x0, #9
    }
    const ei = ms[0].run(10_000);
    const er = ms[1].runRef(10_000);
    try t.expectEqual(er, ei);
    try t.expectEqual(@as(u64, 19), ms[0].regs.x[0]);
    try t.expectEqual(ms[1].regs.x[0], ms[0].regs.x[0]);
}

test "a64 jit: v13 warm-tier compact cap and auto-throttle guard" {
    if (!jc.enabled) return;
    const prog = [_]u32{
        0xd100_0400, // sub x0, x0, #1
        0xb5ff_ffe0, // cbnz x0, -4
        svc,
    };
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    m.code(0x10000, &prog);

    // Stage 1: Simulate a UI CPU running at warm threshold 32768 that has hit 3500 compiles -> >= 131072.
    jc.setThreshold(m.cpu, 32768);
    m.cpu.priv.jit.compiles = 3500;
    m.regs.pc = 0x10000;
    m.regs.x[0] = 20000;
    _ = m.run(50000);
    try t.expectEqual(@as(u64, 0), m.regs.x[0]);
    if (m.cpu.priv.jit.caps & jc.cap_available != 0) {
        try t.expect(m.cpu.priv.jit.threshold >= 131072);
    }

    // Stage 2: 6000 compiles -> >= 262144 (resetCache so prog recompiles cleanly).
    m.cpu.resetCache();
    jc.setThreshold(m.cpu, 32768);
    m.cpu.priv.jit.compiles = 6000;
    m.regs.pc = 0x10000;
    m.regs.x[0] = 20000;
    _ = m.run(50000);
    try t.expectEqual(@as(u64, 0), m.regs.x[0]);
    if (m.cpu.priv.jit.caps & jc.cap_available != 0) {
        try t.expect(m.cpu.priv.jit.threshold >= 262144);
    }
}
