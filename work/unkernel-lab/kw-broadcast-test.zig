// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: broadcast journal invalidates aliases across CPUs and keeps an unrelated page" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const writer = try m.newCpu();
    defer m.freeCpu(writer);
    const p = m.frame();
    const code = [_]u32{ movz_x0_1, svc };
    @memcpy(m.bytes(p)[0..8], std.mem.sliceAsBytes(&code));
    const a = 0x10000;
    const alternate = 0x39000;
    const via = 0x50000;
    const unaffected = 0xa0000;
    m.code(unaffected, &code);
    m.map(a, p, 2 | 8);
    m.map(alternate, p, 2 | 8);
    m.map(via, p, 2 | 4);
    writer.flushAll();
    for (0..3) |_| {
        for ([_]u64{ a, alternate, unaffected }) |pc| {
            m.regs.pc = pc;
            try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
            try t.expectEqual(@as(u64, 1), m.regs.x[0]);
        }
    }
    if (jc.enabled) try t.expect(jitStats(&m).entries > 0);
    const old = m.cpu.execGenOf(unaffected);
    const previousA = m.cpu.execGenOf(a);
    const previousB = m.cpu.execGenOf(alternate);
    @memcpy(m.bytes(p)[0..4], &[_]u8{ 0xa0, 0x00, 0x80, 0xd2 });
    for (0..8) |line| tier.icIvau(writer, 0xab00_0000_0000_0000 | via | (line * 64));
    try t.expect(!tier.quiet(m.cpu));
    try t.expect(tier.quiet(m.cpu));
    try t.expect(m.cpu.execGenOf(a) != previousA);
    try t.expect(m.cpu.execGenOf(alternate) != previousB);
    try t.expectEqual(old, m.cpu.execGenOf(unaffected));
    for ([_]u64{ a, alternate }) |pc| {
        m.regs.pc = pc;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
        try t.expectEqual(@as(u64, 5), m.regs.x[0]);
    }
}

test "a64 jit: broadcast journal falls back on overflow and unknown pages" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const writer = try m.newCpu();
    defer m.freeCpu(writer);
    const pc = 0x14000;
    m.code(pc, &.{ movz_x0_1, svc });
    m.mapData(0xb0000, 1);
    writer.flushAll();
    _ = try m.cpu.lookupIn(tier.Blocks, pc);
    const g0 = m.cpu.execGenOf(pc);
    tier.icIvau(writer, 0xb0000);
    try t.expect(!tier.quiet(m.cpu));
    try t.expectEqual(g0, m.cpu.execGenOf(pc));
    for (0..9) |_| tier.icIvau(writer, 0xb0000);
    try t.expect(!tier.quiet(m.cpu));
    const g1 = m.cpu.execGenOf(pc);
    try t.expect(g1 != g0);
    tier.icIvau(writer, 0xdead_0000);
    try t.expect(!tier.quiet(m.cpu));
    try t.expect(m.cpu.execGenOf(pc) != g1);
}

test "a64 jit: broadcast journal catches interleaved writes to different pages" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const writer = try m.newCpu();
    defer m.freeCpu(writer);
    const second = try m.newCpu();
    defer m.freeCpu(second);
    const pages = [_]u64{ 0x11000, 0x22000, 0x33000 };
    for (pages) |pc| m.code(pc, &.{ movz_x0_1, svc });
    for ([_]*Cpu{ writer, second }) |cpu| cpu.flushAll();
    for (pages) |pc| _ = try m.cpu.lookupIn(tier.Blocks, pc);
    const keep = m.cpu.execGenOf(pages[2]);
    for (pages[0..2], 0..) |pc, i| {
        const word = [_]u32{0xd28000a0 + @as(u32, @intCast(i * 32))};
        @memcpy(m.at(pc)[0..4], std.mem.sliceAsBytes(&word));
        tier.icIvau(if (i == 0) writer else second, pc);
    }
    try t.expect(!tier.quiet(m.cpu));
    try t.expectEqual(keep, m.cpu.execGenOf(pages[2]));
    for (pages[0..2], 0..) |pc, i| {
        m.regs.pc = pc;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
        try t.expectEqual(@as(u64, 5 + i), m.regs.x[0]);
    }
}
