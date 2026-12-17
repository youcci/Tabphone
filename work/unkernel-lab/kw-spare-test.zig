// SPDX-License-Identifier: GPL-2.0-or-later
const Collisions = struct {
    const pcs = [_]u64{ 0x40000, 0x50004, 0x60008, 0x7000c };

    fn setup(m: *Machine) !void {
        for (pcs, 0..) |pc, i| {
            try t.expectEqual(kwemu.blockSet(pcs[0]), kwemu.blockSet(pc));
            const body = [_]u32{ A.addi(0, 0, @intCast(i + 1)), A.svc };
            m.map(pc & ~@as(u64, 4095), m.frame(), R | W | X);
            @memcpy(m.at(pc)[0..8], std.mem.sliceAsBytes(&body));
        }
    }

    fn go(m: *Machine, idx: usize, expected: u64) !void {
        m.regs.pc = pcs[idx];
        m.regs.x[0] = 0;
        const start = m.cpu.icount;
        try expectEv(m, mach.EV_SYSCALL, m.run(4));
        try t.expectEqual(expected, m.regs.x[0]);
        try t.expectEqual(start + 2, m.cpu.icount);
    }
};

test "a64 jit: a conflicting cold block leaves both compiled ways in place" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    try Collisions.setup(&m);
    m.cpu.priv.jit.threshold = 1;
    try Collisions.go(&m, 0, 1);
    try Collisions.go(&m, 1, 2);
    const installs = m.cpu.priv.jit.compiles;
    try t.expectEqual(@as(u64, 2), installs);
    m.cpu.priv.jit.threshold = 262144;
    try Collisions.go(&m, 2, 3);
    const extra = &m.cpu.priv.blocks[kwemu.spillIndex(Collisions.pcs[2])];
    try t.expectEqual(Collisions.pcs[2], extra.pc);
    try t.expectEqual(@as(u32, 262142), extra.jx.st);
    m.cpu.resetNursery();
    try t.expectEqual(kwemu.op_gone, extra.op);
    try Collisions.go(&m, 2, 3);
    try t.expectEqual(@as(u32, 262140), extra.jx.st);
    try Collisions.go(&m, 3, 4);
    try Collisions.go(&m, 0, 1);
    try Collisions.go(&m, 1, 2);
    try t.expectEqual(installs, m.cpu.priv.jit.compiles);
    for (Collisions.pcs[0..2]) |pc| {
        const b = try m.cpu.lookupIn(tier.Blocks, pc);
        try t.expect(jc.slotOf(b) != 0);
    }
}

test "a64 jit: a compiled overflow block revalidates, sees writes and survives primary turnover" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    try Collisions.setup(&m);
    const pc = Collisions.pcs[2];
    m.cpu.priv.jit.threshold = 1;
    for (0..3) |idx| try Collisions.go(&m, idx, idx + 1);
    const extra = &m.cpu.priv.blocks[kwemu.spillIndex(pc)];
    try t.expect(jc.slotOf(extra) != 0);
    const op = extra.op;
    m.cpu.resetNursery();
    m.cpu.flushAll();
    try Collisions.go(&m, 2, 3);
    try t.expectEqual(op, extra.op);
    m.cpu.priv.jit.threshold = 262144;
    std.mem.writeInt(u32, m.at(Collisions.pcs[1])[0..4], A.addi(0, 0, 7), .little);
    m.cpu.flushAll();
    try Collisions.go(&m, 1, 7);
    try Collisions.go(&m, 2, 3);
    try t.expectEqual(op, extra.op);
    m.code(0x91000, &.{ A.strw(3, 2, 0), A.svc });
    m.regs.x[2] = pc;
    m.regs.x[3] = A.addi(0, 0, 11);
    try expectEv(&m, mach.EV_SYSCALL, m.run(30));
    try Collisions.go(&m, 2, 11);
    try t.expect(extra.op != op);
    try t.expectEqual(pc, extra.pc);
    try t.expectEqual(@as(u32, 0), jc.slotOf(extra));
    for (m.cpu.priv.blocks[kwemu.blockSet(pc)..][0..2]) |b| try t.expect(b.pc != pc);
    m.unmap(pc & ~@as(u64, 4095));
    m.regs.pc = pc;
    try expectEv(&m, mach.EV_FAULT, m.run(20));
    m.cpu.resetCache();
    try t.expectEqual(std.math.maxInt(u64), extra.pc);
}
