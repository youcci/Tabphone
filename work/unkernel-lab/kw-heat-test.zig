// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: prior successful compilation can shorten only a fresh long countdown" {
    if (!jc.enabled) return error.SkipZigTest;
    const pc: u64 = 0x1812_34568;
    const host: u64 = 0x2_0123_4568;
    jc.noteCompiled(pc, host);
    try t.expectEqual(@as(u32, 65536), jc.priorBudget(pc, host, 262144, 262144));
    try t.expectEqual(@as(u32, 7), jc.priorBudget(pc, host, 262144, 7));
    try t.expectEqual(@as(u32, 0), jc.priorBudget(pc, host, 0, 0));
    try t.expectEqual(@as(u32, 1), jc.priorBudget(pc, host, 1, 1));
    try t.expectEqual(@as(u32, 500), jc.priorBudget(pc, host, 1000, 500));
    try t.expectEqual(@as(u32, 140000), jc.priorBudget(pc + 4, host + 4, 262144, 140000));
    try t.expectEqual(@as(u32, 150000), jc.priorBudget(pc, host + 4096, 262144, 150000));
    try t.expectEqual(@as(u32, 150000), jc.priorBudget(pc, host & 0xffff_ffff, 262144, 150000));
    try t.expectEqual(@as(u32, 131072), jc.priorBudget(pc, host, 524288, 524288));
}

test "a64 jit: previously compiled address still decodes new instructions" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const pc: u64 = 0x10000;
    m.code(pc, &.{ movz_x0_1, svc });
    const cpu = m.cpu;
    cpu.priv.jit.threshold = 262144;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
    const ways = cpu.priv.blocks[kwemu.blockSet(pc)..][0..2];
    const previous = if (ways[0].pc == pc) &ways[0] else &ways[1];
    try t.expectEqual(pc, previous.pc);
    jc.noteCompiled(pc, previous.host);
    cpu.resetCache();
    @memcpy(m.at(pc)[0..4], &[_]u8{ 0xa0, 0x00, 0x80, 0xd2 }); // mov x0, #5
    m.regs.pc = pc;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
    try t.expectEqual(@as(u64, 5), m.regs.x[0]);
    const current = if (ways[0].pc == pc) &ways[0] else &ways[1];
    try t.expect(current.jx.st > 0 and current.jx.st <= 65536);
}
