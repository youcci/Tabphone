// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 tier: immediate and register moves share add operands without leaking high bits" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const pc: u64 = 0x30000;
    m.code(pc, &.{
        A.movz(1, 0x4321, 3),      // movz x1, #0x4321, lsl #48
        A.addi(1, 1, 17),          // add x1, x1, #17
        0xaa01_03e2,               // mov x2, x1
        0x2a01_03e3,               // mov w3, w1
        0xd51b_d042,               // msr tpidr_el0, x2
        0xd53b_d044,               // mrs x4, tpidr_el0
        A.svc,
    });
    for (0..5) |_| {
        m.regs.pc = pc;
        m.regs.x[0] = 123456;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100));
        try t.expectEqual(@as(u64, 123456), m.regs.x[0]);
        try t.expectEqual(@as(u64, 0x4321_0000_0000_0011), m.regs.x[1]);
        try t.expectEqual(m.regs.x[1], m.regs.x[2]);
        try t.expectEqual(@as(u64, 17), m.regs.x[3]);
        try t.expectEqual(m.regs.x[1], m.regs.x[4]);
    }
}
