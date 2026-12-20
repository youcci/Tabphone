// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 v4: chain_cache epoch invalidates on flush, SMC, and slot drop" {
    var m = try mach.Machine.init(t.allocator);
    defer m.deinit();
    if (!jc.enabled) return;

    const e0 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e0 != 0);

    // flushAll bumps chain_epoch
    m.cpu.flushAll();
    const e1 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e1 != e0);

    // flushRange bumps chain_epoch
    m.cpu.flushRange(0x10000, 0x11000);
    const e2 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e2 != e1);

    // retireAll bumps chain_epoch
    m.cpu.retireAll();
    const e3 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e3 != e2);

    // icInvalidate bumps chain_epoch
    _ = m.cpu.icInvalidate(0x10000);
    const e4 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e4 != e3);

    // resetNursery and resetCache bump chain_epoch
    m.cpu.resetNursery();
    const e5 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e5 != e4);

    m.cpu.resetCache();
    const e6 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e6 != e5);

    // Run an indirect call loop across two distinct pages (exercises chain_cache & exact budget accounting)
    // Page 0x20000: blr x1; subs x0, x0, #1; b.ne -8; brk #0
    // Page 0x21000: add x2, x2, #3; ret
    m.code(0x20000, &.{
        0xd63f_0020, // blr x1
        0xf100_0400, // subs x0, x0, #1
        0x54ff_ffc1, // b.ne 0x20000
        0xd420_0000, // brk #0
    });
    m.code(0x21000, &.{
        0x9100_0c42, // add x2, x2, #3
        0xd65f_03c0, // ret
    });
    m.regs.x[0] = 200;
    m.regs.x[1] = 0x21000;
    m.regs.x[2] = 0;
    m.regs.pc = 0x20000;
    _ = m.run(5000);
    try t.expectEqual(@as(u64, 600), m.regs.x[2]);
    // 200 iterations x (1 + 2 + 2) insns + 1 brk = 1001 insns -> verify tight budget stops early
    m.regs.x[0] = 200;
    m.regs.x[1] = 0x21000;
    m.regs.x[2] = 0;
    m.regs.pc = 0x20000;
    const ev = m.run(50);
    try t.expectEqual(kwemu.Event.Kind.budget, ev.kind);
    try t.expect(m.regs.x[2] > 0 and m.regs.x[2] < 600);

    // Modify target code on 0x21000 (SMC -> must invalidate chain_cache and execute new code!)
    m.code(0x21000, &.{
        0x9100_1c42, // add x2, x2, #7
        0xd65f_03c0, // ret
    });
    m.regs.x[0] = 50;
    m.regs.x[1] = 0x21000;
    m.regs.x[2] = 0;
    m.regs.pc = 0x20000;
    _ = m.run(5000);
    try t.expectEqual(@as(u64, 350), m.regs.x[2]);
}
