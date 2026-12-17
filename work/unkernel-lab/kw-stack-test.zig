// SPDX-License-Identifier: GPL-2.0-or-later
fn stackPair(load: bool, a: u32, b: u32, offset: i32) u32 {
    const off: u32 = @bitCast(@divExact(offset, 8));
    return (if (load) @as(u32, 0xa9400000) else @as(u32, 0xa9000000)) |
        ((off & 127) << 15) | (b << 10) | (20 << 5) | a;
}

fn stackCompare(code: []const u32, stack_addr: u64, budget: u64, compile: bool, warm: bool) !void {
    var a = try Machine.init(t.allocator);
    defer a.deinit();
    var b = try Machine.init(t.allocator);
    defer b.deinit();
    for ([_]*Machine{ &a, &b }) |m| {
        if (jc.enabled) m.cpu.priv.jit.threshold = if (compile) 1 else jc.never;
        m.mapData(0x40000, 1);
        m.code(0x10000, code);
        for (0..4096) |j| m.at(0x40000)[j] = @truncate(j * 13 + 19);
        for (0..21) |j| m.regs.x[j] = 0xfe003aec6969fe32 + @as(u64, j);
        m.regs.x[20] = stack_addr;
        if (warm) {
            const v = try m.cpu.load(u64, 0x40000);
            try m.cpu.store(u64, 0x40000, v);
        }
    }
    const result = a.run(budget);
    try t.expectEqual(b.runRef(budget), result);
    try t.expectEqual(b.cpu.icount, a.cpu.icount);
    try t.expectEqualSlices(u8, std.mem.asBytes(&b.regs), std.mem.asBytes(&a.regs));
    try t.expectEqualSlices(u8, b.at(0x40000), a.at(0x40000));
    if (result == mach.EV_FAULT) {
        try t.expectEqual(b.cpu.ev.addr, a.cpu.ev.addr);
        try t.expectEqual(b.cpu.ev.access, a.cpu.ev.access);
    }
}

test "a64 tier: stack groups preserve ascending and descending offsets and instruction budgets" {
    var words: [21]u32 = undefined;
    for (0..10) |k| {
        const j: u32 = @intCast(k * 2);
        words[k] = stackPair(false, j, j + 1, @as(i32, @intCast(k)) * 16 - 64);
        words[19-k] = stackPair(true, j + 1, j, @as(i32, @intCast(k)) * 16 - 64);
    }
    words[20] = A.svc;
    try stackCompare(&words, 0x40503, 30, false, false);
    try stackCompare(&words, 0x40500, 30, true, true);
    for ([_]u64{ 1, 4, 8, 11, 16, 20, 21 }) |budget| try stackCompare(&words, 0x40040, budget, false, true);
}

test "a64 tier: grouped pairs keep first fault, order and base updates" {
    for ([_]bool{ true, false }) |load| {
        const words = [_]u32{ stackPair(load, 1, 2, 0), stackPair(load, 3, 4, 16),
            stackPair(load, 5, 6, 32), stackPair(load, 7, 8, 48), A.svc };
        for ([_]u64{ 0x40ff8, 0x40feb, 0x40fd0, 0x40fc0 }) |stack_addr| try stackCompare(&words, stack_addr, 10, false, true);
        const reverse = [_]u32{ words[3], words[2], words[1], words[0], A.svc };
        try stackCompare(&reverse, 0x3fff0, 10, false, true);
        const turn = [_]u32{ words[0], words[1], words[2], words[1], words[0], A.svc };
        try stackCompare(&turn, 0x40017, 10, false, true);
    }
    const changed = [_]u32{ stackPair(true, 1, 2, 0), stackPair(true, 20, 4, 16), stackPair(true, 3, 4, 32), A.svc };
    try stackCompare(&changed, 0x40500, 10, false, true);
}
