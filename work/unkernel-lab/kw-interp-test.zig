// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 tier: ADRP+LDR64, TST+B.cond, LDR64+CBZ and block chaining match reference" {
    var m_tier = try Machine.init(t.allocator);
    defer m_tier.deinit();
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();

    // Data page at 0x20000: [0] = 0x1234_5678_9abc_def0, [8] = 0, [16] = 0x00ff
    for ([_]*Machine{ &m_tier, &m_ref }) |m| {
        const pa = m.frame();
        m.map(0x20000, pa, R | W);
        const words: []align(1) u64 = std.mem.bytesAsSlice(u64, m.at(0x20000)[0..24]);
        words[0] = 0x1234_5678_9abc_def0;
        words[1] = 0;
        words[2] = 0x00ff;

        // Page 0x10000:
        //   0x10000: adrp x8, 0x20000         (0x90000088)
        //   0x10004: ldr x9, [x8, #0]         (0xf9400109)  <- ADRP+LDR64 (different dst)
        //   0x10008: cbz x9, +0x10            (0xb4000089)  <- LDR64+CBZ (not taken)
        //   0x1000c: adrp x10, 0x20000        (0x9000008a)
        //   0x10010: ldr x10, [x10, #16]      (0xf940094a)  <- ADRP+LDR64 (same dst)
        //   0x10014: tst x10, #0xff           (0xf2401d5f)
        //   0x10018: b.ne +0x10               (0x54000081)  <- TST+B.NE (taken -> 0x10028)
        //   0x1001c: movz x0, #99             (0xd2800c60)
        //   0x10020: svc #0                   (0xd4000001)
        //   0x10024: nop                      (0xd503201f)
        //   0x10028: ldr x11, [x8, #8]        (0xf940050b)
        //   0x1002c: cbz x11, +0x8            (0xb400004b)  <- LDR64+CBZ (taken -> 0x10034)
        //   0x10030: movz x0, #88             (0xd2800b00)
        //   0x10034: add x0, x9, x10          (0x8b0a0120)
        //   0x10038: b 0x30000                (cross-page chain to 0x30000!)
        m.code(0x10000, &.{
            0x9000_0088, // adrp x8, #0x10000 -> 0x20000
            0xf940_0109, // ldr x9, [x8]
            0xb400_0089, // cbz x9, .+16
            0x9000_008a, // adrp x10, #0x10000 -> 0x20000
            0xf940_094a, // ldr x10, [x10, #16]
            0xf240_1d5f, // tst x10, #0xff
            0x5400_0081, // b.ne .+16 (0x10028)
            0xd280_0c60, // movz x0, #99
            0xd400_0001, // svc #0
            0xd503_201f, // nop
            0xf940_050b, // ldr x11, [x8, #8]
            0xb400_004b, // cbz x11, .+8 (0x10034)
            0xd280_0b00, // movz x0, #88
            0x8b0a_0120, // add x0, x9, x10
            0x1400_7ff2, // b +0x1ffc8 -> 0x30000
        });
        // Page 0x30000: cross-page chain target, loops back to 0x10000 x1 times
        m.code(0x30000, &.{
            0xf100_0421, // subs x1, x1, #1
            0x5400_0040, // b.eq +8 (0x3000c)
            0x17ff_7ffe, // b 0x10000
            0xd400_0001, // svc #0
        });
        m.regs.pc = 0x10000;
        m.regs.x[1] = 20;
    }
    try t.expectEqual(m_ref.runRef(10000), m_tier.run(10000));
    try t.expectEqual(m_ref.cpu.icount, m_tier.cpu.icount);
    try t.expect(std.mem.eql(u8, std.mem.asBytes(&m_ref.regs), std.mem.asBytes(&m_tier.regs)));

    // Fault precision test: ADRP to unmapped page 0x50000 + LDR64_I must leave
    // ADRP's register written and report fault at LDR64_I's exact PC (0x40004).
    for ([_]*Machine{ &m_tier, &m_ref }) |m| {
        m.code(0x40000, &.{
            0x9000_0088, // adrp x8, #0x10000 -> 0x50000 (unmapped!)
            0xf940_0109, // ldr x9, [x8] -> fault at 0x40004
            0xd400_0001,
        });
        m.regs.pc = 0x40000;
        m.regs.x[8] = 0;
        m.regs.x[9] = 0xdead;
    }
    try t.expectEqual(m_ref.runRef(100), m_tier.run(100));
    try t.expectEqual(@as(u64, 0x40004), m_tier.regs.pc);
    try t.expectEqual(@as(u64, 0x50000), m_tier.regs.x[8]);
    try t.expectEqual(@as(u64, 0xdead), m_tier.regs.x[9]);
    try t.expectEqual(m_ref.cpu.icount, m_tier.cpu.icount);
}
