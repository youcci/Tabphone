// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v7 ARM64 JIT lockstep & O(1) invalidation filter tests:
// 1. O(1) chain_vpns filter: flushRange on unrelated data pages preserves chain_epoch
//    and cached indirect targets; flushRange on a cached code page invalidates O(1)
//    so patched code executes safely.
// 2. Universal D-TLB promotion across NEON vector LD1/ST1 + atomic LDAR/LDAPR/STLR
//    + Wasm-SIMD DC ZVA across 4 KiB page boundaries.

test "a64 v7 jit: O(1) chain_vpns filter skips data flushRange and invalidates code flushRange" {
    if (!jc.enabled) return;
    const main_prog = [_]u32{
        0xaa0a03ec, // mov x12, x10
        0xd63f0180, // blr x12
        0xaa0b03ec, // mov x12, x11
        0xd63f0180, // blr x12
        0xf1000442, // subs x2, x2, #1
        0x54ffff61, // b.ne -20
        svc,
    };
    const t1 = [_]u32{
        0x91000c63, // add x3, x3, #3
        0xd65f03c0, // ret
    };
    const t2 = [_]u32{
        0x91001463, // add x3, x3, #5
        0xd65f03c0, // ret
    };

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        m.code(0x10000, &main_prog);
        m.code(0x20000, &t1);
        m.code(0x30000, &t2);
    }
    for (0..3) |_| {
        for (&ms) |*m| {
            m.regs.pc = 0x10000;
            m.regs.x[10] = 0x20000;
            m.regs.x[11] = 0x30000;
            m.regs.x[2] = 60;
            m.regs.x[3] = 0;
        }
        try t.expectEqual(ms[1].runRef(50000), ms[0].run(50000));
        try t.expectEqual(@as(u64, 480), ms[0].regs.x[3]);
        try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
    }

    // Flushing unrelated data pages 0x50000..0x54000 must preserve chain_epoch in O(1)
    const ep_before = ms[0].cpu.priv.jit.chain_epoch;
    ms[0].cpu.flushRange(0x50000, 0x54000);
    try t.expectEqual(ep_before, ms[0].cpu.priv.jit.chain_epoch);

    // Patch 0x30000 and flush page 0x30000 -> O(1) chain_vpns hit invalidates chain_epoch!
    const t2_new = [_]u32{
        0x91002c63, // add x3, x3, #11
        0xd65f03c0, // ret
    };
    ms[0].code(0x30000, &t2_new);
    ms[0].cpu.flushRange(0x30000, 0x31000);
    if (ms[0].cpu.priv.jit.chain) {
        try t.expect(ms[0].cpu.priv.jit.chain_epoch != ep_before);
    }

    ms[0].regs.pc = 0x10000;
    ms[0].regs.x[10] = 0x20000;
    ms[0].regs.x[11] = 0x30000;
    ms[0].regs.x[2] = 20;
    ms[0].regs.x[3] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), ms[0].run(50000));
    try t.expectEqual(@as(u64, 280), ms[0].regs.x[3]); // 20 * (3 + 11)
}

test "a64 v7 jit: SIMD DC ZVA + vector LD1/ST1 + atomic LDAR/STLR D-TLB promotion lockstep" {
    // 1) Self-loop zeroing 2.5 pages (160 x 64 B = 10240 B) via DC ZVA, x0 across 3 pages
    const zva_prog = [_]u32{
        0xd50b7420, // dc zva, x0
        0x91010000, // add x0, x0, #64
        0xf1000442, // subs x2, x2, #1
        0x54ffffa1, // b.ne -12 (self-loop)
        svc,
    };
    try v6CheckLockstep(&zva_prog, &.{}, 4, 200000, struct {
        fn s(m: *Machine) void {
            for (0..4) |p| @memset(m.at(0x40000 + p * 4096)[0..4096], 0xab);
            m.regs.x[0] = 0x40020; // unaligned within 64B block -> rounds down to 0x40000
            m.regs.x[2] = 160;
        }
    }.s);

    var mz = try Machine.init(t.allocator);
    defer mz.deinit();
    mz.cpu.priv.a64.isa = c.implemented;
    mz.mapData(0x40000, 4);
    mz.code(0x10000, &zva_prog);
    for (0..4) |p| @memset(mz.at(0x40000 + p * 4096)[0..4096], 0xab);
    mz.regs.pc = 0x10000;
    mz.regs.x[0] = 0x40020;
    mz.regs.x[2] = 160;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), mz.run(200000));
    for (0..10240) |i| try t.expectEqual(@as(u8, 0), mz.at(0x40000 + i)[0]);
    try t.expectEqual(@as(u8, 0xab), mz.at(0x40000 + 10240)[0]);

    // 2) Vector LD1 {v0.16b, v1.16b} + ST1 {v0.16b, v1.16b} copy loop across 4 KiB page crossing
    const vec_prog = [_]u32{
        0x4cdfa000, // ld1 {v0.16b, v1.16b}, [x0], #32
        0x4c9fa020, // st1 {v0.16b, v1.16b}, [x1], #32
        0xf1000442, // subs x2, x2, #1
        0x54ffffa1, // b.ne -12 (self-loop)
        svc,
    };
    try v6CheckLockstep(&vec_prog, &.{}, 4, 200000, struct {
        fn s(m: *Machine) void {
            for (0..6000) |i| m.at(0x40000 + i)[0] = @truncate(i *% 37 +% 13);
            for (0..2) |p| @memset(m.at(0x42000 + p * 4096)[0..4096], 0);
            m.regs.x[0] = 0x40000;
            m.regs.x[1] = 0x42000;
            m.regs.x[2] = 180;
        }
    }.s);

    // 3) Atomic LDAR + LDAPR + STLR loop across 4 KiB page crossing
    const atom_prog = [_]u32{
        0xc8dffc04, // ldar x4, [x0]
        0xf8bfc005, // ldapr x5, [x0]
        0x8b050084, // add x4, x4, x5
        0xc89ffc24, // stlr x4, [x1]
        0x91002000, // add x0, x0, #8
        0x91002021, // add x1, x1, #8
        0xf1000442, // subs x2, x2, #1
        0x54ffff21, // b.ne -28 (self-loop)
        svc,
    };
    try v6CheckLockstep(&atom_prog, &.{}, 4, 200000, struct {
        fn s(m: *Machine) void {
            for (0..600) |i| {
                const v: u64 = @as(u64, i) *% 0x102030405 +% 7;
                @memcpy(m.at(0x40000 + i * 8)[0..8], std.mem.asBytes(&v));
            }
            for (0..2) |p| @memset(m.at(0x42000 + p * 4096)[0..4096], 0);
            m.regs.x[0] = 0x40000;
            m.regs.x[1] = 0x42000;
            m.regs.x[2] = 600;
        }
    }.s);
}
