// SPDX-License-Identifier: GPL-2.0-or-later
fn checkDispatchRun(words: []const u32, data_base: u64, budget: u64) !void {
    var a = try Machine.init(t.allocator);
    defer a.deinit();
    var b = try Machine.init(t.allocator);
    defer b.deinit();
    for ([_]*Machine{ &a, &b }) |m| {
        if (jc.enabled) m.cpu.priv.jit.threshold = jc.never;
        m.code(0x30000, words);
        m.mapData(0x50000, 1);
        m.regs.x[10] = data_base;
        for (0..8) |i| m.regs.x[i] = 0xff00_2000_8000_0000 + i;
        @memset(m.at(0x50000)[0..4096], 0x6a);
    }
    const result = a.run(budget);
    try t.expectEqual(b.runRef(budget), result);
    try t.expectEqual(b.cpu.icount, a.cpu.icount);
    try t.expectEqualSlices(u8, std.mem.asBytes(&b.regs), std.mem.asBytes(&a.regs));
    try t.expectEqualSlices(u8, b.at(0x50000)[0..4096], a.at(0x50000)[0..4096]);
    if (result == mach.EV_FAULT) try t.expectEqual(b.cpu.ev.addr, a.cpu.ev.addr);
}

test "a64 tier: adjacent flag branches, mixed move widths and budget edges" {
    const code = [_]u32{
        A.movz(1, 21, 0), A.addi(1, 1, 21),
        0xaa00_03e2, 0x2a02_03e3, 0xaa03_03e4, // mov x2,x0; mov w3,w2; mov x4,x3
        A.subsi(31, 1, 42), A.bcond(0, 2), A.addi(1, 1, 1),
        0xeb04_007f, A.bcond(1, 2), A.addi(3, 3, 1), // cmp x3,x4; b.ne
        0x6b04_0065, A.bcond(8, 2), A.addi(4, 4, 7), // subs w5,w3,w4; b.hi
        A.svc,
    };
    for ([_]u64{ 1, 4, 6, 8, 10, 15, 50 }) |budget| try checkDispatchRun(&code, 0x50000, budget);
}

test "a64 tier: repeated register pairs preserve faults on each access" {
    const stores = [_]u32{ 0xa900_1544, 0xa901_1d46, 0xa902_0540, A.svc };
    const loads = [_]u32{ 0xa940_0540, 0xa941_0d42, 0xa942_1544, A.svc };
    for ([_]u64{ 0x50000, 0x50fd8, 0x50fe0, 0x50fe8, 0x50ff0, 0x50ff8 }) |data_base| {
        try checkDispatchRun(&stores, data_base, 100);
        try checkDispatchRun(&loads, data_base, 100);
    }
}
