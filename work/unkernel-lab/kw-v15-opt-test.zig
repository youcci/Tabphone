// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v15 ARM64 JIT & Block-Cache unit tests:
// 1. Once-per-page super-page deduplication (`page_done_tag`/`page_done_ver`)
//    prevents re-trigger storms AND safely skips selfLoop on a page that already
//    owns a live compiled region (regression test for rg.n == 0 + selfLoop).
// 2. Exec-only `flushRange()` preserves `val_epoch` on unrelated data VAs and
//    bumps `val_epoch` on executed code VAs.

test "a64 v15 jit: super-page compilePage deduplicates per page and stays safe on selfLoop + existing region" {
    if (!jc.enabled) return;
    const blk_a = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x1400_000f, // b +0x3c (0x10040)
    };
    const blk_b = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x7100_0421, // subs w1, w1, #1
        0x54ff_fdc1, // b.ne 0x10000
        0x1400_002d, // b 0x10100 (0x1004c + 0xb4 = 0x10100 -> 45 insns = 0x2d)
    };
    // Self-loop on the SAME 4 KiB page 0x10000 at 0x10100:
    // Executes 3000 iterations AFTER page 0x10000 already owns a compiled region!
    const blk_self = [_]u32{
        0x7100_0442, // subs w2, w2, #1 (0x10100)
        0x54ff_ffe1, // b.ne 0x10100 (self-loop!)
        svc,
    };

    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    const pf = m.frame();
    m.map(0x10000, pf, mach.R | mach.X);
    @memcpy(m.at(0x10000)[0..8], std.mem.sliceAsBytes(&blk_a));
    @memcpy(m.at(0x10040)[0..16], std.mem.sliceAsBytes(&blk_b));
    @memcpy(m.at(0x10100)[0..12], std.mem.sliceAsBytes(&blk_self));

    jc.setThreshold(m.cpu, 262144);
    jc.setPageHeat(m.cpu, 4096);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 0;
    m.regs.x[1] = 1500;
    m.regs.x[2] = 3000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100000));
    try t.expectEqual(@as(u64, 3000), m.regs.x[0]);
    try t.expectEqual(@as(u64, 0), m.regs.x[2]);
    // Must compile page 0x10000 at most once (zero storm, zero OOB crash on selfLoop!).
    try t.expectEqual(@as(u32, 1), m.cpu.priv.jit.page_compiles);
}

test "a64 v15: flushRange preserves val_epoch on data VAs and bumps on exec VAs" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;

    const prog = [_]u32{
        0x9100_0400, // add x0, x0, #1
        svc,
    };
    m.code(0x10000, &prog);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 41;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1000));
    try t.expectEqual(@as(u64, 42), m.regs.x[0]);

    const epoch_before = m.cpu.priv.val_epoch;
    // Flushing an unrelated data page (not in tlb_x / chain_vpns) MUST NOT bump val_epoch!
    m.cpu.flushRange(0x40000000, 0x40004000);
    try t.expectEqual(epoch_before, m.cpu.priv.val_epoch);

    // Flushing the actual executed code page (0x10000) MUST bump val_epoch!
    m.cpu.flushRange(0x10000, 0x11000);
    try t.expect(m.cpu.priv.val_epoch != epoch_before);
}
