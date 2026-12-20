// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 v3 asid: multi-mm TLB preservation, shared_gen, generation invalidation, cross-ASID SMC and LRU eviction" {
    const run_mod = @import("../run.zig");

    var m = try Machine.initSize(t.allocator, 4 << 20);
    defer m.deinit();
    if (jc.enabled) m.cpu.priv.jit.threshold = 1;

    // Helper to allocate a fresh root PGD and map a single leaf page at `va`.
    const Map = struct {
        fn newPgd(mm: *Machine) u64 {
            return mm.frame();
        }
        fn mapIn(mm: *Machine, pgd: u64, va: u64, pa: u64, perm: u64) void {
            var table = pgd;
            inline for (.{ 3, 2, 1 }) |lvl| {
                const idx: usize = @intCast((va >> (12 + 9 * lvl)) & 511);
                const off = idx * 8;
                const slot = mm.bytes(table)[off .. off + 8];
                var e = std.mem.readInt(u64, slot[0..8], .little);
                if (e & 1 == 0) {
                    const next = mm.frame();
                    e = ((next >> 12) << 10) | 1;
                    std.mem.writeInt(u64, slot[0..8], e, .little);
                }
                table = ((e >> 10) & ((1 << 44) - 1)) << 12;
            }
            const idx0: usize = @intCast((va >> 12) & 511);
            const pte = ((pa >> 12) << 10) | 1 | (1 << 4) | (1 << 6) | (1 << 7) | perm;
            std.mem.writeInt(u64, mm.bytes(table)[idx0 * 8 ..][0..8], pte, .little);
        }
    };

    const R: u64 = 1 << 1;
    const W: u64 = 1 << 2;
    const X: u64 = 1 << 3;

    const pgd1 = Map.newPgd(&m);
    const pgd2 = Map.newPgd(&m);

    // Distinct private data pages at VA 0x20000 and 0x21000
    const d1_pa = m.frame();
    const d1b_pa = m.frame();
    const d2_pa = m.frame();
    std.mem.writeInt(u64, m.bytes(d1_pa)[0..8], 0x1111_2222_3333_4444, .little);
    std.mem.writeInt(u64, m.bytes(d1b_pa)[0..8], 0xaaaa_bbbb_cccc_dddd, .little);
    std.mem.writeInt(u64, m.bytes(d2_pa)[0..8], 0x5555_6666_7777_8888, .little);
    Map.mapIn(&m, pgd1, 0x20000, d1_pa, R | W);
    Map.mapIn(&m, pgd1, 0x21000, d1b_pa, R | W);
    Map.mapIn(&m, pgd2, 0x20000, d2_pa, R | W);

    // Shared code page at VA 0x12000 (like dyld_shared_cache): ldr x0, [x1]; svc
    const shared_pa = m.frame();
    const shared_code = [_]u32{ 0xf940_0020, mach.svc0 };
    @memcpy(m.bytes(shared_pa)[0 .. shared_code.len * 4], std.mem.sliceAsBytes(&shared_code));
    Map.mapIn(&m, pgd1, 0x12000, shared_pa, R | X);
    Map.mapIn(&m, pgd2, 0x12000, shared_pa, R | X);

    // 1. Run mm1, switch to mm2, switch back to mm1: shared_gen reuses exact exec gen, data stays isolated
    run_mod.setAsid(m.cpu, pgd1, 1, 1);
    for (0..3) |_| {
        m.regs.x[1] = 0x20000;
        m.regs.pc = 0x12000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        try t.expectEqual(@as(u64, 0x1111_2222_3333_4444), m.regs.x[0]);
    }
    const gen1 = m.cpu.execGenOf(0x12000);
    try t.expect(gen1 != 0);

    run_mod.setAsid(m.cpu, pgd2, 2, 1);
    m.regs.x[1] = 0x20000;
    m.regs.pc = 0x12000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, 0x5555_6666_7777_8888), m.regs.x[0]);
    try t.expectEqual(gen1, m.cpu.execGenOf(0x12000)); // shared_gen reused!

    // Switch back to mm1 with same gen=1: bank stays hot
    run_mod.setAsid(m.cpu, pgd1, 1, 1);
    m.regs.x[1] = 0x21000;
    m.regs.pc = 0x12000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, 0xaaaa_bbbb_cccc_dddd), m.regs.x[0]);

    // 2. Generation mismatch while inactive invalidates stale PTE automatically
    const d1_new_pa = m.frame();
    std.mem.writeInt(u64, m.bytes(d1_new_pa)[0..8], 0x9999_8888_7777_6666, .little);
    run_mod.setAsid(m.cpu, pgd2, 2, 1);
    Map.mapIn(&m, pgd1, 0x20000, d1_new_pa, R | W);
    run_mod.setAsid(m.cpu, pgd1, 1, 2); // gen 1 -> 2 flushes mm1's bank
    m.regs.x[1] = 0x20000;
    m.regs.pc = 0x12000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, 0x9999_8888_7777_6666), m.regs.x[0]);

    // 3. Targeted flushAsidRange on inactive bank updates only the flushed page
    const d1_v3_pa = m.frame();
    std.mem.writeInt(u64, m.bytes(d1_v3_pa)[0..8], 0xfeed_face_dead_beef, .little);
    run_mod.setAsid(m.cpu, pgd2, 2, 1);
    Map.mapIn(&m, pgd1, 0x20000, d1_v3_pa, R | W);
    run_mod.flushAsidRange(m.cpu, 1, 3, 0x20000, 0x21000);
    run_mod.setAsid(m.cpu, pgd1, 1, 3);
    m.regs.x[1] = 0x20000;
    m.regs.pc = 0x12000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, 0xfeed_face_dead_beef), m.regs.x[0]);

    // 4. Cross-ASID SMC: mm2 writes into a writable alias of mm1's decoded code page
    const smc_pa = m.frame();
    const smc_v1 = [_]u32{ 0xd280_00e0, mach.svc0 }; // mov x0, #7; svc
    @memcpy(m.bytes(smc_pa)[0 .. smc_v1.len * 4], std.mem.sliceAsBytes(&smc_v1));
    Map.mapIn(&m, pgd1, 0x14000, smc_pa, R | X);
    Map.mapIn(&m, pgd2, 0x30000, smc_pa, R | W); // writable alias in mm2!
    const write_pa = m.frame();
    const write_code = [_]u32{ 0xb900_0022, mach.svc0 }; // str w2, [x1]; svc
    @memcpy(m.bytes(write_pa)[0 .. write_code.len * 4], std.mem.sliceAsBytes(&write_code));
    Map.mapIn(&m, pgd2, 0x15000, write_pa, R | X);

    // Pre-fill mm2's write TLB for 0x30000 BEFORE mm1 decodes smc_pa
    run_mod.setAsid(m.cpu, pgd2, 2, 1);
    m.regs.x[1] = 0x30000;
    m.regs.x[2] = 0xd280_00e0; // same word
    m.regs.pc = 0x15000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));

    // Now mm1 decodes & JITs 0x14000 (must flag mm2's write-TLB entry via unified WRmap!)
    run_mod.setAsid(m.cpu, pgd1, 1, 3);
    for (0..3) |_| {
        m.regs.pc = 0x14000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        try t.expectEqual(@as(u64, 7), m.regs.x[0]);
    }

    // Trigger resetNursery while mm2 is active (must keep smc_pa marked because mm1's tlb_x holds it!)
    run_mod.setAsid(m.cpu, pgd2, 2, 1);
    m.cpu.resetNursery();

    // Now mm2 overwrites smc_pa[0] with `mov x0, #42` (0xd280_0540)
    m.regs.x[1] = 0x30000;
    m.regs.x[2] = 0xd280_0540;
    m.regs.pc = 0x15000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));

    // Switch back to mm1: must see NEW instruction `mov x0, #42`!
    run_mod.setAsid(m.cpu, pgd1, 1, 3);
    m.regs.pc = 0x14000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, 42), m.regs.x[0]);

    // 5. LRU eviction across >8 mm_ids preserves WRmap invariants
    for (3..14) |id| {
        run_mod.setAsid(m.cpu, pgd2, id, 1);
        m.regs.x[1] = 0x20000;
        m.regs.pc = 0x12000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        m.cpu.rmapCheck();
    }
}
