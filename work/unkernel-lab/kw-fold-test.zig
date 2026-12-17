// SPDX-License-Identifier: GPL-2.0-or-later
fn checkFold(words: []const u32, lhs: u64, rhs: u64, budget: u64, compile: bool) !void {
    var a = try Machine.init(t.allocator);
    defer a.deinit();
    var b = try Machine.init(t.allocator);
    defer b.deinit();
    for ([_]*Machine{ &a, &b }) |m| {
        if (jc.enabled) m.cpu.priv.jit.threshold = if (compile) 1 else jc.never;
        m.code(0x30000, words);
        m.regs.x[0] = lhs;
        m.regs.x[1] = rhs;
    }
    const result = a.run(budget);
    try t.expectEqual(b.runRef(budget), result);
    try t.expectEqual(b.cpu.icount, a.cpu.icount);
    try t.expectEqualSlices(u8, std.mem.asBytes(&b.regs), std.mem.asBytes(&a.regs));
}

test "a64 tier: tagged CMP pairs preserve all conditions and both widths" {
    const cmp = [_]u32{ 0xeb01_001f, 0x6b01_001f, A.subsi(31, 0, 1), 0x7100_041f };
    for (cmp, 0..) |op, k| {
        const min: u64 = if (k % 2 == 0) 0x8000_0000_0000_0000 else 0x5555_5555_8000_0000;
        for (0..16) |condition| {
            const words = [_]u32{ op, A.bcond(@intCast(condition), 2), A.addi(2, 2, 1), A.svc };
            for ([_]u64{ min, 1, 0, min - 1 }) |lhs| try checkFold(&words, lhs, 1, 32, false);
        }
    }
}

test "a64 tier: tagged pairs keep instruction budgets and nonmatching writes" {
    const code = [_]u32{
        A.movz(2, 21, 0), A.addi(2, 2, 21),
        A.movz(3, 5, 2),    0x1100_0463, // add w3,w3,#1
        A.movz(4, 33, 0),   A.addi(5, 4, 1),
        A.subsi(31, 2, 42), A.bcond(0, 2),
        A.addi(1, 1, 1), 0xeb01_001f, // cmp x0,x1
        A.bcond(1, 2),   A.addi(3, 3, 1),
        0x6b01_0005,     A.bcond(8, 2), // subs w5,w0,w1
        A.addi(4, 4, 7), A.svc,
    };
    for ([_]bool{ false, true }) |compile| {
        for (1..18) |budget| try checkFold(&code, 0xabcd_0000_8000_0000, 1, budget, compile);
    }
}
