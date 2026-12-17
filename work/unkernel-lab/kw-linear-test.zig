// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 tier: contiguous validation detects each word through the page boundary" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const page: u64 = 0x30000;
    m.map(page, m.frame(), R | X);
    const bytes = m.at(page);
    const fill = [_]u32{A.addi(0, 0, 1)} ** 1024;
    @memcpy(bytes, std.mem.sliceAsBytes(&fill));
    for (1..tier.max_block + 1) |length| {
        const pos = 4096 - 4 * length;
        const b = try m.cpu.lookupIn(tier.Blocks, page + pos);
        try t.expectEqual(@as(u8, 1), b.linear);
        try t.expectEqual(length, b.ninsn);
        try t.expect(tier.Blocks.validate(m.cpu, b));
        for (0..length) |k| {
            bytes[pos + k * 4 + 3] ^= 0x80;
            try t.expect(!tier.Blocks.validate(m.cpu, b));
            bytes[pos + k * 4 + 3] ^= 0x80;
        }
        try t.expect(tier.Blocks.validate(m.cpu, b));
    }
}

test "a64 tier: followed jumps that cancel still validate the actual branch path" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const page: u64 = 0x30000;
    // 0 -> 4 -> 2, then SVC. End pc equals start + count * 4.
    m.code(page, &.{ 0x14000004, A.addi(0, 0, 1), A.svc, A.svc, 0x17fffffe });
    const b = try m.cpu.lookupIn(tier.Blocks, page);
    try t.expectEqual(@as(u8, 0), b.linear);
    try t.expectEqual(@as(u16, 3), b.ninsn);
    try t.expectEqual(page + 12, b.end_pc);
    m.at(page)[4] ^= 1; // skipped
    try t.expect(tier.Blocks.validate(m.cpu, b));
    m.at(page)[16] ^= 1; // followed branch outside the contiguous range
    try t.expect(!tier.Blocks.validate(m.cpu, b));
}
