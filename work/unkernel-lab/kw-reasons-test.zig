// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 tier: JIT release history separates aliases and forgets collisions" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    var b = kwemu.Block{ .pc = 0x10000, .tgen = 0, .host = 0x80000, .end_pc = 0x10008, .n = 2, .ninsn = 2, .op = 0, .mask = 1 };
    const p = &m.cpu.priv;
    try t.expectEqual(@as(u32, 0), p.recentLoss(&b));
    p.recordLoss(&b, 4);
    try t.expectEqual(@as(u32, 4), p.recentLoss(&b));
    b.host += 4096;
    try t.expectEqual(@as(u32, 8), p.recentLoss(&b));
    b.host -= 4096;
    var other = b;
    other.pc ^= (1 << 15) | 4;
    p.recordLoss(&other, 1);
    try t.expectEqual(@as(u32, 0), p.recentLoss(&b));
    try t.expectEqual(@as(u32, 1), p.recentLoss(&other));
}

test "a64 tier: JIT reason sampling preserves timer interrupt and retired count" {
    if (!jc.enabled or @import("run.zig").use_ref) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.mapData(0x40000, 1);
    const bell: *volatile u32 = @ptrCast(@alignCast(m.at(0x40000).ptr));
    m.cpu.irq_pending = bell;
    m.cpu.priv.jit.threshold = 262144;
    m.code(0x11000, &.{ A.strw(5, 6, 0), A.b(-1) });
    m.regs.x[5] = 1;
    m.regs.x[6] = 0x40000;
    m.regs.pc = 0x11000;
    const start = m.cpu.icount;
    try expectEv(&m, mach.EV_INTERRUPT, m.run(100000));
    try t.expectEqual(start + 2, m.cpu.icount);
    try t.expectEqual(@intFromEnum(tier.StopTier.decoded), m.cpu.priv.a64.stop_tier);
    const detail = m.cpu.priv.a64._stop_pad;
    try t.expectEqual(@as(u32, 1), detail & 255);
    try t.expectEqual(@as(u32, 1), (detail >> 8) & 63);
    try t.expectEqual(@as(u32, 1), (detail >> 14) & 31);
    try t.expectEqual(@as(u32, 18), (detail >> 19) & 31);
    bell.* = 0;
    m.cpu.irq_pending = null;
}
