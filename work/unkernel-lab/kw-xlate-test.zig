// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: sparse exec flush covers the first and last set, both ways and page zero" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const cpu = m.cpu;
    const pages = [_]u64{ 0, 0x3f000, 0x40000, 0x13f000, 0x23f000, 0x33f000, 0x3ff000, 0x400000, 0x7ff000 };
    // These include four pages that collided in the original 256 sets.
    try t.expectEqual(@as(usize, 2048), cpu.priv.tlb_x.len);
    for (pages) |pc| {
        try t.expectEqual(@as(u64, 0), cpu.execGenOf(pc));
        m.code(pc, &.{ movz_x0_1, svc });
    }
    for (pages) |pc| _ = try cpu.lookupIn(tier.Blocks, pc);
    for (pages) |pc| try t.expect(cpu.execGenOf(pc) > 0);
    cpu.flushRange(0x3ff000, 0x400001);
    for (pages) |pc| try t.expectEqual(pc == 0x3ff000 or pc == 0x400000, cpu.execGenOf(pc) == 0);
    for (pages) |pc| _ = try cpu.lookupIn(tier.Blocks, pc);
    cpu.flushAll();
    for (&cpu.priv.tlb_x) |e| {
        try t.expectEqual(@as(u64, 0), e.gen);
        try t.expectEqual(std.math.maxInt(u64), e.tag);
    }
    for (cpu.priv.exec_sets) |bits| try t.expectEqual(@as(u64, 0), bits);
    // Stale blocks cannot run from a page that lost execute permission.
    m.remap(0x7ff000, m.frame());
    m.regs.pc = 0x7ff000;
    try t.expectEqual(@as(u32, mach.EV_FAULT), m.run(100));
    try t.expectEqual(@as(u64, 0x7ff000), cpu.ev.addr);
}

test "a64 jit: sparse exec retirement covers physical aliases after a changed instruction" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const p = m.frame();
    const aliases = [_]u64{ 0x3ff000, 0x7ff000, 0x810000 };
    @memcpy(m.bytes(p)[0..8], std.mem.sliceAsBytes(&[_]u32{ movz_x0_1, svc }));
    for (aliases) |pc| m.map(pc, p, 2 | 8);
    var gens: [aliases.len]u64 = undefined;
    for (0..3) |_| {
        for (aliases, 0..) |pc, i| {
            m.regs.pc = pc;
            try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
            try t.expectEqual(@as(u64, 1), m.regs.x[0]);
            gens[i] = m.cpu.execGenOf(pc);
        }
    }
    if (jc.enabled) try t.expect(jitStats(&m).entries > 0);
    m.cpu.retireAll();
    for (aliases, 0..) |pc, i| {
        try t.expect(m.cpu.execGenOf(pc) != gens[i]);
        gens[i] = m.cpu.execGenOf(pc);
    }
    @memcpy(m.bytes(p)[0..4], &[_]u8{ 0xa0, 0x00, 0x80, 0xd2 });
    m.cpu.icInvalidate(aliases[0]);
    for (aliases, 0..) |pc, i| {
        try t.expect(m.cpu.execGenOf(pc) != gens[i]);
        m.regs.pc = pc;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
        try t.expectEqual(@as(u64, 5), m.regs.x[0]);
    }
    m.remap(aliases[0], m.frame());
    m.cpu.flushRange(aliases[0], aliases[0] + 4096);
    m.regs.pc = aliases[0];
    try t.expectEqual(@as(u32, mach.EV_FAULT), m.run(100));
    m.regs.pc = aliases[1];
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
    try t.expectEqual(@as(u64, 5), m.regs.x[0]);
}
