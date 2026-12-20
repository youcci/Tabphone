// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v8 ARM64 JIT tests:
// 1. Filtered RET/RETAA/RETAB memberTail dispatch lockstep across deep
//    polymorphic call chains (BL, BLR, RET) from multiple call sites.
// 2. Page-targeted O(1) icInvalidate filter: IC IVAU on unrelated data page
//    preserves chain_epoch; IC IVAU on a cached code page invalidates
//    safely so self-modifying / JSC-patched code executes the new instruction.

test "a64 v8 jit: filtered RET dispatch matches interpreter across polymorphic callers" {
    if (!jc.enabled) return;
    // Shared leaf callee at 0x30000: add x3, x3, x0; ret (called from two distinct callers!)
    const callee = [_]u32{
        0x8b000063, // add x3, x3, x0
        0xd65f03c0, // ret
    };
    // Nested helper at 0x20000: save x30 in x19, mov x0,#7, bl 0x30000, mov x0,#11, blr x12, mov x30,x19, ret
    const helper = [_]u32{
        0xaa1e03f3, // mov x19, x30
        0xd28000e0, // mov x0, #7
        0x94003ffe, // bl +0xfff8 (0x20008 -> 0x30000)
        0xd2800160, // mov x0, #11
        0xd63f0180, // blr x12 (0x30000)
        0xaa1303fe, // mov x30, x19
        0xd65f03c0, // ret
    };
    // Main loop at 0x10000: calls helper at 0x20000 and callee at 0x30000 directly in a loop
    const main_prog = [_]u32{
        0x94004000, // bl +0x10000 (0x10000 -> 0x20000)
        0xd2800060, // mov x0, #3
        0x94007ffe, // bl +0x1fff8 (0x10008 -> 0x30000)
        0xf1000442, // subs x2, x2, #1
        0x54ffff81, // b.ne -16 (0x10000)
        svc,
    };

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        m.code(0x10000, &main_prog);
        m.code(0x20000, &helper);
        m.code(0x30000, &callee);
    }
    for (0..4) |_| {
        for (&ms) |*m| {
            m.regs.pc = 0x10000;
            m.regs.x[2] = 60;
            m.regs.x[3] = 0;
            m.regs.x[12] = 0x30000;
        }
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), ms[0].run(1_000_000));
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), ms[1].runRef(1_000_000));
        // Each iter adds 7 + 11 + 3 = 21; 60 iters = 1260
        try t.expectEqual(@as(u64, 1260), ms[0].regs.x[3]);
        try t.expectEqual(ms[1].regs.x[3], ms[0].regs.x[3]);
    }
}

test "a64 v8 jit: page-targeted icInvalidate preserves unrelated chains and invalidates cached code" {
    if (!jc.enabled) return;
    const caller = [_]u32{
        0x94004000, // bl 0x20000
        0xf1000442, // subs x2, x2, #1
        0x54ffffc1, // b.ne -8
        svc,
    };
    const target_v1 = [_]u32{
        0x91000463, // add x3, x3, #1
        0xd65f03c0, // ret
    };
    const target_v2 = [_]u32{
        0x91001c63, // add x3, x3, #7
        0xd65f03c0, // ret
    };

    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    m.code(0x10000, &caller);
    m.code(0x20000, &target_v1);
    m.map(0x40000, m.frame(), mach.R | mach.W);

    // Warm JIT + chain_cache + RAS
    for (0..4) |_| {
        m.regs.pc = 0x10000;
        m.regs.x[2] = 200;
        m.regs.x[3] = 0;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1_000_000));
        try t.expectEqual(@as(u64, 200), m.regs.x[3]);
    }
    const e_before = m.cpu.priv.jit.chain_epoch;

    // IC IVAU on unrelated non-code page 0x40000 must preserve chain_epoch!
    _ = m.cpu.icInvalidate(0x40000);
    try t.expectEqual(e_before, m.cpu.priv.jit.chain_epoch);

    // Rewrite cached code page 0x20000 and call icInvalidate(0x20000) -> MUST bump chain_epoch & run new code!
    @memcpy(m.at(0x20000)[0..8], std.mem.sliceAsBytes(&target_v2));
    _ = m.cpu.icInvalidate(0x20000);
    try t.expect(m.cpu.priv.jit.chain_epoch != e_before);

    m.regs.pc = 0x10000;
    m.regs.x[2] = 50;
    m.regs.x[3] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1_000_000));
    try t.expectEqual(@as(u64, 350), m.regs.x[3]);
}
