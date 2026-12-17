// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: two warming entries keep their progress across cold calls" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    try Collisions.setup(&m);
    const limit: u32 = 262144;
    m.cpu.priv.jit.threshold = limit;
    // Prime the pair before measuring. Installing a second distinct PC
    // otherwise halves the first one's initial two credits to one.
    for (Collisions.pcs[0..2]) |pc| {
        const b = try m.cpu.lookupIn(tier.Blocks, pc);
        try t.expectEqual(limit, b.jx.st);
    }
    for (0..1024) |_| {
        try Collisions.go(&m, 0, 1);
        try Collisions.go(&m, 1, 2);
    }
    const ways = m.cpu.priv.blocks[kwemu.blockSet(Collisions.pcs[0])..][0..2];
    for (ways) |b| try t.expectEqual(limit - 2048, b.jx.st);
    const extra = &m.cpu.priv.blocks[kwemu.spillIndex(Collisions.pcs[2])];
    try Collisions.go(&m, 2, 3);
    try t.expectEqual(Collisions.pcs[2], extra.pc);
    try t.expectEqual(limit - 2, extra.jx.st);
    // Repeating the same overflow lookup cannot charge the residents twice.
    try Collisions.go(&m, 2, 3);
    try t.expectEqual(limit - 4, extra.jx.st);
    for (ways) |b| try t.expectEqual(limit - 1984, b.jx.st);
    try Collisions.go(&m, 0, 1);
    try Collisions.go(&m, 1, 2);
    for (ways) |b| try t.expectEqual(limit - 1986, b.jx.st);
    try t.expect(!jc.spillInstead(m.cpu, ways, extra));
}

test "a64 jit: an equally warm overflow entry is not overwritten or aged" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    try Collisions.setup(&m);
    const limit: u32 = 262144;
    m.cpu.priv.jit.threshold = limit;
    for (0..2) |i| try Collisions.go(&m, i, i + 1);
    const ways = m.cpu.priv.blocks[kwemu.blockSet(Collisions.pcs[0])..][0..2];
    for (ways) |*b| b.jx.st = limit - 4096;
    try Collisions.go(&m, 2, 3);
    const extra = &m.cpu.priv.blocks[kwemu.spillIndex(Collisions.pcs[2])];
    try t.expectEqual(Collisions.pcs[2], extra.pc);
    extra.jx.st = limit - 3968;
    try t.expect(!jc.spillInstead(m.cpu, ways, extra));
    for (ways) |b| try t.expectEqual(limit - 3968, b.jx.st);
    try t.expectEqual(limit - 3968, extra.jx.st);
    extra.jx.st -= 1;
    try t.expect(!jc.spillInstead(m.cpu, ways, extra));
    try Collisions.go(&m, 2, 3);
    try t.expectEqual(limit - 3971, extra.jx.st);
}
