// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: a collision ages the surviving block gradually, with a bounded lifetime" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.jit.threshold = 65536;
    const ways = m.cpu.priv.blocks[0..2];
    ways[0].pc = 0x4000;
    ways[1].pc = 0x8000;
    ways[0].jx.st = 25536;
    ways[1].jx.st = 65536;
    try t.expectEqual(@as(usize, 1), jc.victim(m.cpu, ways, 0));
    try t.expectEqual(@as(u32, 30536), ways[0].jx.st);
    for (0..100) |_| {
        _ = jc.victim(m.cpu, ways, 0);
    }
    try t.expectEqual(@as(u32, 65536), ways[0].jx.st);
    try t.expectEqual(@as(usize, 0), jc.victim(m.cpu, ways, 0));
    ways[1].jx.st = 65535;
    try t.expectEqual(@as(usize, 0), jc.victim(m.cpu, ways, 1));
    try t.expectEqual(@as(u32, 65536), ways[1].jx.st);
    m.cpu.priv.jit.threshold = 32768;
    ways[0].jx.st = 1;
    try t.expectEqual(@as(usize, 1), jc.victim(m.cpu, ways, 0));
    try t.expectEqual(@as(u32, 4097), ways[0].jx.st);
    try t.expectEqual(@as(u32, 65536), ways[1].jx.st);
}
