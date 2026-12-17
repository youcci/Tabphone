// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: the last enlarged block index survives publication and reset" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const pc: u64 = 0x3fff8;
    const set = kwemu.blockSet(pc);
    try t.expectEqual(@as(usize, 65534), set);
    var words = [_]u32{0xd503201f} ** 1024;
    words[1022] = 0x9100_0400; // add x0, x0, #1
    words[1023] = svc;
    m.code(0x3f000, &words);
    m.cpu.priv.victim[set / 2] = 1;
    m.regs.x[0] = 0;
    for (1..3) |iteration| {
        m.regs.pc = pc;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        try t.expectEqual(@as(u64, iteration), m.regs.x[0]);
        const last = &m.cpu.priv.blocks[set + 1];
        try t.expectEqual(pc, last.pc);
        const slot = jc.slotOf(last);
        try t.expect(slot != 0);
        const members = &m.cpu.priv.jit.members[slot - 1];
        try t.expect(std.mem.indexOfScalar(u32, members, 65536) != null);
    }
    m.cpu.resetCache();
    try t.expectEqual(@as(u64, std.math.maxInt(u64)), m.cpu.priv.blocks[set + 1].pc);
}
