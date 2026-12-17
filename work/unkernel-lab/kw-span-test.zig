// SPDX-License-Identifier: GPL-2.0-or-later
fn checkSpan(words: []const u32, va: u64, pages: usize) !void {
    var fast = try Machine.init(t.allocator);
    defer fast.deinit();
    var reference = try Machine.init(t.allocator);
    defer reference.deinit();
    const pc: u64 = 0x30000;
    const data: u64 = 0x50000;
    for ([_]*Machine{ &fast, &reference }) |m| {
        m.code(pc, words);
        m.mapData(data, pages);
        for (0..pages) |i| {
            const bytes = m.at(data + i * 4096);
            for (bytes[0..4096], 0..) |*value, j| value.* = @truncate(j +% (i * 31));
        }
    }
    // A cold miss resumes through the interpreter, including the first
    // access. Subsequent in-page iterations must execute in generated code.
    for (0..3) |_| {
        for ([_]*Machine{ &fast, &reference }) |m| {
            m.regs.pc = pc;
            m.regs.x[10] = va;
            for (0..8) |i| {
                m.regs.x[i] = 0x7777_3333_aaaa_5555 + i;
                m.regs.v[i] = @bitCast([2]u64{ 91 + i, 333 - i });
            }
        }
        const ev = fast.run(200);
        try t.expectEqual(reference.runRef(200), ev);
        try t.expectEqual(reference.cpu.icount, fast.cpu.icount);
        try t.expectEqualSlices(u8, std.mem.asBytes(&reference.regs), std.mem.asBytes(&fast.regs));
        for (0..pages) |i| {
            const page = data + 4096 * i;
            try t.expectEqualSlices(u8, reference.at(page)[0..4096], fast.at(page)[0..4096]);
        }
        if (ev == mach.EV_FAULT) try t.expectEqual(reference.cpu.ev.addr, fast.cpu.ev.addr);
    }
    if (jc.enabled) try t.expect(jitStats(&fast).entries != 0);
}

test "a64 jit: same-page spans preserve order and stop before a changed base" {
    try checkSpan(&.{
        0xa901_1d46, 0xa900_1544, // stp x6,x7,+16 then x4,x5,+0
        0xa940_0540, 0xa941_0d42, // ldp x0,x1,+0 then x2,x3,+16
        0xf900_0143, 0xf900_0542, 0xf900_0941, // str x3,x2,x1
        0xf940_0944, 0xf940_0545, 0xf940_0146, // reverse ldr
        svc,
    }, 0x50211, 1);
    // x10 is loaded by the second LDP. The remaining op must use the
    // new value, which deliberately points outside the two mappings.
    try checkSpan(&.{ 0xa940_0540, 0xa941_0d4a, 0xa942_1544, svc }, 0x50c00, 2);
    try checkSpan(&.{ 0xf940_0140, 0xf940_054a, 0xf940_0945, svc }, 0x50c00, 2);
}

test "a64 jit: packed vector moves and memory faults resume at precise PCs" {
    const vec = [_]u32{
        0xad00_1544, 0xad01_1d46, // stp q4,q5 and q6,q7
        0xad41_0d42, 0xad40_0540, // ldp q2,q3 and q0,q1
        0x3d80_0141, 0x3d80_0540, // str q1 then q0
        0x3dc0_0543, 0x3dc0_0142, // ldr q3 then q2
        svc,
    };
    try checkSpan(&vec, 0x50100, 1);
    try checkSpan(&vec, 0x50fe0, 2);
    try checkSpan(&vec, 0x50fe0, 1);
    try checkSpan(&.{ 0xa900_1544, 0xa901_1d46, svc }, 0x50ff0, 1);
    try checkSpan(&.{ 0xa940_0540, 0xa941_0d42, svc }, 0x50fe8, 1);
    try checkSpan(&.{ 0xa940_0540, 0xa941_0d42, svc }, 0x50ff0, 2);
}
