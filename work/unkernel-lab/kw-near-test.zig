// SPDX-License-Identifier: GPL-2.0-or-later
fn seedNeighbor(m: *Machine, pc: u64, heat: u32) !*kwemu.Block {
    const block = try m.cpu.lookupIn(tier.Blocks, pc);
    block.jx.st = m.cpu.priv.jit.threshold - heat;
    return block;
}

fn startNeighbors(m: *Machine) !void {
    if (!jc.enabled) return error.SkipZigTest;
    if (m.cpu.priv.jit.threshold == jc.never) return error.SkipZigTest;
    m.cpu.priv.jit.threshold = 262144;
    m.cpu.priv.jit.region_max = jc.max_members;
}

test "a64 jit: same-page additions prefer the four warmest eligible blocks and respect invalidation" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    try startNeighbors(&m);
    // Leave an undecoded gap between routines. The decoder appends a
    // synthetic goto after an SVC and gatherRegion follows that target.
    var words = [_]u32{0} ** 32;
    for (0..8) |i| {
        words[i * 4] = movz_x0_1;
        words[i * 4 + 1] = svc;
    }
    const pc: u64 = 0x10000;
    m.code(pc, &words);
    m.code(0x20000, &.{ movz_x0_7, svc });
    const far = try seedNeighbor(&m, 0x20000, 64000);
    var sites: [7]*kwemu.Block = undefined;
    for ([_]u32{ 5000, 0, 30000, 6000, 4095, 8000, 18000 }, 0..) |heat, i| {
        sites[i] = try seedNeighbor(&m, pc + (i + 1) * 16, heat);
    }
    const head = try seedNeighbor(&m, pc, 262143);
    m.regs.pc = pc;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    const slot = jc.slotOf(head);
    try t.expect(slot != 0);
    for (sites, 0..) |site, i| {
        try t.expectEqual(if (i == 2 or i == 3 or i >= 5) slot else @as(u32, 0), jc.slotOf(site));
    }
    try t.expectEqual(@as(u32, 0), jc.slotOf(far));
    const at = pc + 48;
    m.regs.pc = at;
    m.regs.x[0] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, 1), m.regs.x[0]);
    @memcpy(m.at(at)[0..4], std.mem.asBytes(&movz_x0_7));
    m.cpu.flushAll();
    m.regs.pc = at;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, 7), m.regs.x[0]);
    try t.expectEqual(@as(u64, 6), m.cpu.icount);
}

test "a64 jit: a branch target takes the last slot ahead of a warmer neighbor" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    try startNeighbors(&m);
    const pc: u64 = 0x10000;
    const cbz_x9_8: u32 = 0xb400_0049;
    m.code(pc, &.{ cbz_x9_8, svc, movz_x0_7, svc, movz_x0_1, svc });
    m.cpu.priv.jit.region_max = 2;
    const extra = try seedNeighbor(&m, pc + 16, 60000);
    const target = try seedNeighbor(&m, pc + 8, 4);
    const head = try seedNeighbor(&m, pc, 262143);
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(10));
    try t.expectEqual(@as(u64, 7), m.regs.x[0]);
    try t.expect(jc.slotOf(head) != 0);
    try t.expectEqual(jc.slotOf(head), jc.slotOf(target));
    try t.expectEqual(@as(u32, 0), jc.slotOf(extra));
}

test "a64 jit: same-page additions exclude stale and cold blocks and cap instruction cost" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    try startNeighbors(&m);
    const pc: u64 = 0x10000;
    var words = [_]u32{movz_x0_7} ** 154;
    for ([_]usize{ 1, 3, 5, 37, 69, 101, 134, 153 }) |k| words[k] = svc;
    m.code(pc, &words);
    const stale = try seedNeighbor(&m, pc + 8, 62000);
    m.cpu.flushAll();
    const cold = try seedNeighbor(&m, pc + 16, 4095);
    const a = try seedNeighbor(&m, pc + 6 * 4, 4096);
    const d = try seedNeighbor(&m, pc + 38 * 4, 4200);
    const e = try seedNeighbor(&m, pc + 70 * 4, 4300);
    const long = try seedNeighbor(&m, pc + 102 * 4, 64000);
    const head = try seedNeighbor(&m, pc, 262143);
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(10));
    const slot = jc.slotOf(head);
    try t.expect(slot != 0);
    for ([_]*kwemu.Block{ a, stale, cold, long }) |site| try t.expectEqual(@as(u32, 0), jc.slotOf(site));
    for ([_]*kwemu.Block{ d, e }) |site| try t.expectEqual(slot, jc.slotOf(site));
}
