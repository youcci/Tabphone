// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v14 ARM64 JIT & Block-Cache unit + lockstep tests:
// 1. Per-slot slot_gen invalidation: drop/free bumps slot_gen[slot] in O(1)
//    without wiping chain_epoch for all other live slots, while rejecting
//    stale slot_ic / chain_cache / RAS entries for the freed slot.
// 2. Zero-read Blocks.validate() bypass on pure switch_mm (setPgd) with exact
//    invalidation on global_tlb_epoch bump (munmap/mprotect/ptrace) and SMC.
// 3. Page-heat super-page batch compilation + canonical PC-sorted region order.

test "a64 v14 jit: per-slot slot_gen invalidates only freed slot without wiping chain_epoch" {
    if (!jc.enabled) return;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    if (!m.cpu.priv.jit.chain) return;

    const prog = [_]u32{
        0xd63f_0020, // blr x1
        0xd63f_0040, // blr x2
        0x7100_0463, // subs w3, w3, #1
        0x54ff_ffa1, // b.ne -12
        svc,
    };
    const fn1 = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0xd65f_03c0, // ret
    };
    const fn2 = [_]u32{
        0x9100_0800, // add x0, x0, #2
        0xd65f_03c0, // ret
    };
    m.code(0x10000, &prog);
    m.code(0x20000, &fn1);
    m.code(0x30000, &fn2);

    jc.setThreshold(m.cpu, 64);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 0;
    m.regs.x[1] = 0x20000;
    m.regs.x[2] = 0x30000;
    m.regs.x[3] = 80;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(50000));
    try t.expectEqual(@as(u64, 240), m.regs.x[0]);

    const b2 = try m.cpu.lookupIn(tier.Blocks, 0x20000);
    const b3 = try m.cpu.lookupIn(tier.Blocks, 0x30000);
    try t.expect(b2.jx.st >= jc.compiled);
    try t.expect(b3.jx.st >= jc.compiled);
    const slot2: usize = @intCast(b2.jx.st & jc.slot_mask);
    const slot3: usize = @intCast(b3.jx.st & jc.slot_mask);
    const ep_before = m.cpu.priv.jit.chain_epoch;
    const sgen2_before = m.cpu.priv.jit.slot_gen[slot2];
    const sgen3_before = m.cpu.priv.jit.slot_gen[slot3];

    // Drop ONLY b2 -> slot_gen[slot2] bumps, chain_epoch and slot_gen[slot3] are PRESERVED!
    jc.drop(m.cpu, b2);
    try t.expectEqual(ep_before, m.cpu.priv.jit.chain_epoch);
    try t.expect(m.cpu.priv.jit.slot_gen[slot2] != sgen2_before);
    try t.expectEqual(sgen3_before, m.cpu.priv.jit.slot_gen[slot3]);

    // Overwrite fn1 at 0x20000 and force decode of b2 WITHOUT bumping chain_epoch:
    // caller's stale slot_ic / chain_cache entry for 0x20000 MUST be rejected by sgen!
    const fn1_new = [_]u32{
        0x9100_1400, // add x0, x0, #5
        0xd65f_03c0, // ret
    };
    @memcpy(m.at(0x20000)[0..8], std.mem.sliceAsBytes(&fn1_new));
    b2.op = kwemu.op_gone;
    m.regs.pc = 0x10000;
    m.regs.x[0] = 0;
    m.regs.x[3] = 20;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(50000));
    try t.expectEqual(@as(u64, 140), m.regs.x[0]); // 20 * (5 + 2)
}

test "a64 v14: fast validate bypass on pure setPgd switch_mm and exact invalidation on global TLB epoch" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;

    const prog = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x9100_0800, // add x0, x0, #2
        svc,
    };
    m.code(0x10000, &prog);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1000));
    try t.expectEqual(@as(u64, 3), m.regs.x[0]);

    const blk = try m.cpu.lookupIn(tier.Blocks, 0x10000);
    const ve0 = m.cpu.priv.val_epoch;
    try t.expectEqual(ve0, blk.val_epoch);

    // Pure setPgdSwitch (switch_mm) must preserve val_epoch and still revalidate cleanly
    kwemu.setPgdSwitch(m.cpu, m.cpu.pgd);
    try t.expectEqual(ve0, m.cpu.priv.val_epoch);
    m.regs.pc = 0x10000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1000));
    try t.expectEqual(@as(u64, 6), m.regs.x[0]);

    // Rewriting code + global TLB epoch bump (munmap/mprotect/ptrace) + setPgdSwitch MUST
    // advance val_epoch on lookupSlow and catch the modified instructions!
    const prog2 = [_]u32{
        0x9100_2800, // add x0, x0, #10
        svc,
    };
    @memcpy(m.at(0x10000)[0..8], std.mem.sliceAsBytes(&prog2));
    kwemu.bumpGlobalTlbEpoch();
    kwemu.setPgdSwitch(m.cpu, m.cpu.pgd);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(1000));
    try t.expectEqual(@as(u64, 10), m.regs.x[0]);
    try t.expect(m.cpu.priv.val_epoch != ve0);
}

test "a64 v14 jit: page-heat super-page batch compilation compiles flat multi-block page canonically" {
    if (!jc.enabled) return;
    // Two separate blocks on page 0x10000: 0x10000 jumps to 0x10040, which loops back to 0x10000.
    // Neither block crosses per-block threshold 262144 alone, but page_heat crosses 4096
    // and compiles the page canonically in one super-page module.
    const blk_a = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x1400_000f, // b +0x3c (0x10004 + 0x3c = 0x10040)
    };
    const blk_b = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x7100_0421, // subs w1, w1, #1
        0x54ff_fde1, // b.ne 0x10000 (0x10048 - 0x48 = 0x10000 -> imm19 = -18 = 0x7ffee -> 0x54fffdc1)
        svc,
    };
    // Exact branch immediate: 0x10048 -> 0x10000 is -72 bytes = -18 insns.
    // imm19 = (-18) & 0x7ffff = 0x7ffee; (0x7ffee << 5) | 1 = 0xfffdc1 -> 0x54fffdc1.
    const blk_b_exact = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x7100_0421, // subs w1, w1, #1
        0x54ff_fdc1, // b.ne 0x10000
        svc,
    };
    _ = blk_b;

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        const pf = m.frame();
        m.map(0x10000, pf, mach.R | mach.X);
        @memcpy(m.at(0x10000)[0..8], std.mem.sliceAsBytes(&blk_a));
        @memcpy(m.at(0x10040)[0..16], std.mem.sliceAsBytes(&blk_b_exact));
        m.regs.pc = 0x10000;
        m.regs.x[0] = 0;
        m.regs.x[1] = 1500;
    }
    jc.setThreshold(ms[0].cpu, 262144);
    jc.setPageHeat(ms[0].cpu, 4096);
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), ms[0].run(50000));
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), ms[1].runRef(50000));
    try t.expectEqual(@as(u64, 3000), ms[0].regs.x[0]);
    try t.expectEqual(ms[1].regs.x[0], ms[0].regs.x[0]);
    try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
    try t.expect(ms[0].cpu.priv.jit.page_compiles >= 1);
    const ba = try ms[0].cpu.lookupIn(tier.Blocks, 0x10000);
    const bb = try ms[0].cpu.lookupIn(tier.Blocks, 0x10040);
    try t.expect(ba.jx.st >= jc.compiled);
    try t.expect(bb.jx.st >= jc.compiled);
}

test "a64 v14 jit: PIC canonical regions emit byte-identical Wasm across independent CPUs with different op/way layouts" {
    if (!jc.enabled) return;
    const blk_a = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x1400_000f, // b +0x3c (0x10040)
    };
    const blk_b = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x7100_0421, // subs w1, w1, #1
        0x54ff_fdc1, // b.ne 0x10000
        svc,
    };
    const dummy = [_]u32{
        0x9100_0c00, // add x0, x0, #3
        0x9100_1000, // add x0, x0, #4
        0x9100_1400, // add x0, x0, #5
        svc,
    };

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        const pf = m.frame();
        m.map(0x10000, pf, mach.R | mach.X);
        @memcpy(m.at(0x10000)[0..8], std.mem.sliceAsBytes(&blk_a));
        @memcpy(m.at(0x10040)[0..16], std.mem.sliceAsBytes(&blk_b));
        m.code(0x20000, &dummy);
    }

    // Shift ms[1]'s tenured ring & slot pool by running + compiling a different dummy block first!
    jc.setThreshold(ms[1].cpu, 64);
    ms[1].regs.pc = 0x20000;
    ms[1].regs.x[0] = 0;
    for (0..30) |_| {
        ms[1].regs.pc = 0x20000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), ms[1].run(1000));
    }

    // Now compile the 2-block region on page 0x10000 on BOTH CPUs:
    // ms[0] enters at 0x10000 (slot 0, tenured op 0); ms[1] enters at 0x10040 (slot 1+, shifted op)!
    jc.setThreshold(ms[0].cpu, 262144);
    jc.setPageHeat(ms[0].cpu, 4096);
    ms[0].regs.pc = 0x10000;
    ms[0].regs.x[0] = 0;
    ms[0].regs.x[1] = 1500;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), ms[0].run(50000));
    const slot0: usize = @intCast((try ms[0].cpu.lookupIn(tier.Blocks, 0x10000)).jx.st & jc.slot_mask);
    const len0: usize = ms[0].cpu.priv.jit.size[slot0];
    const bytes0 = try t.allocator.dupe(u8, ms[0].cpu.priv.jit.buf[0..len0]);
    defer t.allocator.free(bytes0);

    jc.setThreshold(ms[1].cpu, 262144);
    jc.setPageHeat(ms[1].cpu, 4096);
    ms[1].regs.pc = 0x10040;
    ms[1].regs.x[0] = 0;
    ms[1].regs.x[1] = 1500;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), ms[1].run(50000));
    const slot1: usize = @intCast((try ms[1].cpu.lookupIn(tier.Blocks, 0x10000)).jx.st & jc.slot_mask);
    const len1: usize = ms[1].cpu.priv.jit.size[slot1];
    const bytes1 = ms[1].cpu.priv.jit.buf[0..len1];

    // Prove slot/op differed between CPUs yet emitted multi-block Wasm is 100% BYTE-FOR-BYTE IDENTICAL!
    try t.expect(slot0 != slot1);
    try t.expect(len0 > 64);
    try t.expectEqualSlices(u8, bytes0, bytes1);
    // And verify execution produced exact results on ms[1] (1500 * 2 - 1 = 2999 since entry was 0x10040)
    try t.expectEqual(@as(u64, 2999), ms[1].regs.x[0]);
}
