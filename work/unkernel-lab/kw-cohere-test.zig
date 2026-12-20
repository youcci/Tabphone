// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: cohere invalidates aliases across CPUs and keeps unrelated pages" {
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
    // 64 lines of the same 4 KiB page (a full page clear-cache burst)
    for (0..64) |line| tier.icIvau(writer, 0xab00_0000_0000_0000 | via | (line * 64));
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

test "a64 jit: cohere skips epoch bump for unexecuted pages and handles large bursts" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const writer = try m.newCpu();
    defer m.freeCpu(writer);
    const pc = 0x14000;
    const other = 0x24000;
    m.code(pc, &.{ movz_x0_1, svc });
    m.code(other, &.{ movz_x0_1, svc });
    m.mapData(0xb0000, 1);
    writer.flushAll();
    _ = try m.cpu.lookupIn(tier.Blocks, pc);
    _ = try m.cpu.lookupIn(tier.Blocks, other);
    const g0 = m.cpu.execGenOf(pc);
    const go0 = m.cpu.execGenOf(other);
    // Unexecuted page: no CPU has decoded it, so remote CPU stays completely quiet
    // (unless its host page happened to alias an earlier test's page in global_code_pages,
    // in which case retireTag still keeps unrelated pages intact).
    tier.icIvau(writer, 0xb0000);
    _ = tier.quiet(m.cpu);
    try t.expectEqual(g0, m.cpu.execGenOf(pc));
    try t.expectEqual(go0, m.cpu.execGenOf(other));
    // 512 IC IVAU calls on `other` (8 pages worth) fit easily in 2048-entry journal
    // and never retire unrelated `pc`.
    for (0..512) |i| tier.icIvau(writer, other + (i & 63) * 64);
    try t.expect(!tier.quiet(m.cpu));
    try t.expectEqual(g0, m.cpu.execGenOf(pc));
    try t.expect(m.cpu.execGenOf(other) != go0);
    // Overflow past 2048 entries safely falls back to retireAll
    for (0..2050) |_| tier.icIvau(writer, other);
    try t.expect(!tier.quiet(m.cpu));
    const g1 = m.cpu.execGenOf(pc);
    try t.expect(g1 != g0);
    // Unmapped/unknown VA safely falls back to retireAll
    tier.icIvau(writer, 0xdead_0000);
    try t.expect(!tier.quiet(m.cpu));
    try t.expect(m.cpu.execGenOf(pc) != g1);
}

test "a64 jit: cohere catches interleaved writes to different pages" {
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
