// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: eviction history only transfers one countdown to the same mapping" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const cpu = m.cpu;
    cpu.priv.jit.threshold = 65536;
    const pc: u64 = 0x10000;
    const host: u64 = 0x2_1234_8000;
    try t.expectEqual(jc.never, cpu.recallHeat(pc, host));
    cpu.rememberHeat(pc, host, 30122);
    try t.expectEqual(jc.never, cpu.recallHeat(pc, host & 0xffff_ffff));
    try t.expectEqual(jc.never, cpu.recallHeat(pc ^ 0x4004, host));
    try t.expectEqual(@as(u32, 30122), cpu.recallHeat(pc, host));
    try t.expectEqual(jc.never, cpu.recallHeat(pc, host));
    cpu.rememberHeat(pc, host, 5123);
    cpu.rememberHeat(pc, host, jc.compiled | 1);
    cpu.rememberHeat(pc, host, jc.never);
    cpu.rememberHeat(pc, host, 65535);
    try t.expectEqual(@as(u32, 5123), cpu.recallHeat(pc, host));
    cpu.rememberHeat(pc, host, 50000);
    cpu.priv.jit.threshold = 32768;
    try t.expectEqual(jc.never, cpu.recallHeat(pc, host));
    cpu.priv.jit.threshold = 65536;
    try t.expectEqual(jc.never, cpu.recallHeat(pc, host));
    cpu.rememberHeat(pc, host, 3333);
    cpu.resetCache();
    try t.expectEqual(jc.never, cpu.recallHeat(pc, host));
}

test "a64 jit: a recalled block decodes the current instructions" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const cpu = m.cpu;
    const pc: u64 = 0x10000;
    m.code(pc, &.{ movz_x0_1, svc });
    cpu.priv.jit.threshold = 65536;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
    const set = kwemu.blockSet(pc);
    const blocks = cpu.priv.blocks[set..][0..2];
    const decoded = if (blocks[0].pc == pc) &blocks[0] else &blocks[1];
    try t.expectEqual(pc, decoded.pc);
    const host = decoded.host;
    cpu.resetCache();
    @memcpy(m.at(pc)[0..4], &[_]u8{ 0xa0, 0x00, 0x80, 0xd2 }); // mov x0, #5
    cpu.rememberHeat(pc, host, 7800);
    m.regs.pc = pc;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
    try t.expectEqual(@as(u64, 5), m.regs.x[0]);
    const current = if (blocks[0].pc == pc) &blocks[0] else &blocks[1];
    try t.expect(current.jx.st > 0 and current.jx.st <= 7800);
    try t.expectEqual(jc.never, cpu.recallHeat(pc, host));
}
