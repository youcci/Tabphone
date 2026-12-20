// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: enlarged A64-aligned block table, sparse exec-TLB and gentle aging" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    // 0x1fffc hashes to set 32767 -> ways 65534 and 65535 (member id 65536).
    const pc: u64 = 0x1fffc;
    const set = kwemu.blockSet(pc);
    try t.expectEqual(@as(usize, 65534), set);
    var words = [_]u32{0xd503201f} ** 1024;
    words[1023] = svc;
    m.code(0x1f000, &words);
    m.cpu.priv.victim[set / 2] = 1;
    m.regs.x[0] = 0;
    for (0..2) |_| {
        m.regs.pc = pc;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        const last = &m.cpu.priv.blocks[set + 1];
        try t.expectEqual(pc, last.pc);
        const slot = jc.slotOf(last);
        try t.expect(slot != 0);
        const members = &m.cpu.priv.jit.members[slot - 1];
        try t.expect(std.mem.indexOfScalar(u32, members, 65536) != null);
    }
    // Two distinct adjacent A64 instructions hash to distinct sets (no bit-0 waste).
    try t.expect(kwemu.blockSet(0x10000) != kwemu.blockSet(0x10004));
    // Gentle aging preserves >= 93% of accumulated progress on a cold collision.
    var ways = [2]kwemu.Block{
        .{ .pc = 0x1000, .tgen = 1, .host = 0x1000, .end_pc = 0x1004, .op = 0, .n = 1, .ninsn = 1, .mask = 1, .jx = .{ .st = 100_000 } },
        .{ .pc = 0x2000, .tgen = 1, .host = 0x2000, .end_pc = 0x2004, .op = 1, .n = 1, .ninsn = 1, .mask = 1, .jx = .{ .st = 260_000 } },
    };
    const old_thr = m.cpu.priv.jit.threshold;
    m.cpu.priv.jit.threshold = 262_144;
    const picked = jc.victim(m.cpu, &ways, 0);
    m.cpu.priv.jit.threshold = old_thr;
    try t.expectEqual(@as(usize, 1), picked);
    // Warm way had 162,144 heat; 1/16 decay removes 10,134, leaving st = 110,134.
    try t.expectEqual(@as(u32, 100_000 + (162_144 >> 4)), ways[0].jx.st);
    m.cpu.resetCache();
    try t.expectEqual(@as(u64, std.math.maxInt(u64)), m.cpu.priv.blocks[set + 1].pc);
}
