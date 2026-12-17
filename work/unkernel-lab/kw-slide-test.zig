// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: slide wrap keeps later ops and compilation progress, protects moved copies" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    var ops: [256]u32 = undefined;
    for (0..128) |i| {
        ops[2 * i] = movz_x0_1;
        ops[2 * i + 1] = svc;
    }
    const pc: u64 = 0x10000;
    m.code(pc, &ops);
    // Header, movz, generic svc, goto, raw instructions.
    const stride = 5;
    shrinkArena(&m, 43 * stride + 1 + tier.Blocks.max_slots, 1024);
    const cpu = m.cpu;
    const first = try cpu.lookupIn(tier.Blocks, pc);
    const moved = try cpu.lookupIn(tier.Blocks, pc + 8);
    if (jc.enabled) first.jx.st = 777;
    cpu.tenure(moved, stride - 1);
    const saved = moved.op;
    for (2..43) |i| _ = try cpu.lookupIn(tier.Blocks, pc + i * 8);
    const recent = try cpu.lookupIn(tier.Blocks, pc + 43 * 8);
    const retained = recent.op;
    try t.expectEqual(@as(u64, 44 * stride), cpu.priv.ops_used);
    _ = try cpu.lookupIn(tier.Blocks, pc + 44 * 8);
    try t.expectEqual(kwemu.op_gone, first.op);
    try t.expectEqual(saved, moved.op);
    try t.expectEqual(retained, recent.op);
    try t.expectEqual(@as(u64, stride), cpu.priv.ops_used);
    if (jc.enabled) try t.expectEqual(@as(u32, 777), (try cpu.lookupIn(tier.Blocks, pc)).jx.st);
    // A changed retained block must still go through normal revalidation.
    @memcpy(m.at(pc + 43 * 8)[0..4], &[_]u8{ 0xa0, 0x00, 0x80, 0xd2 });
    cpu.flushAll();
    m.regs.pc = pc + 43 * 8;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
    try t.expectEqual(@as(u64, 5), m.regs.x[0]);
    cpu.resetNursery();
    try t.expectEqual(@as(u64, 0), cpu.priv.old_end);
    try t.expectEqual(@as(u64, 0), cpu.priv.old_next);
    try t.expectEqual(saved, moved.op);
}

test "a64 jit: slide unequal laps retire long records and reset safely" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const pc: u64 = 0x10000;
    var words = [_]u32{0x9100_0400} ** 256;
    for (0..96) |i| words[i] = svc;
    m.code(pc, &words);
    // A standalone generic svc takes four slots including its header.
    shrinkArena(&m, 33 * 4 + 1 + tier.Blocks.max_slots, 1024);
    const cpu = m.cpu;
    for (0..33) |i| _ = try cpu.lookupIn(tier.Blocks, pc + i * 4);
    // A long block makes the first lap larger than its successor.
    const end = try cpu.lookupIn(tier.Blocks, pc + 96 * 4);
    try t.expect(end.op != kwemu.op_gone);
    try t.expectEqual(@as(u64, 33 * 4 + 1 + tier.Blocks.max_slots), cpu.priv.ops_used);
    for (33..67) |i| _ = try cpu.lookupIn(tier.Blocks, pc + i * 4);
    try t.expectEqual(@as(u64, 34 * 4), cpu.priv.ops_used);
    _ = try cpu.lookupIn(tier.Blocks, pc + 67 * 4);
    try t.expectEqual(kwemu.op_gone, end.op);
    cpu.resetCache();
    try t.expectEqual(@as(u64, 0), cpu.priv.old_end);
    try t.expectEqual(@as(u64, 0), cpu.priv.old_next);
    try t.expectEqual(@as(u32, 1), (try cpu.lookupIn(tier.Blocks, pc)).op);
}
