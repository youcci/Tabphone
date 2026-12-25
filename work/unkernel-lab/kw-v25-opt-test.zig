// SPDX-License-Identifier: GPL-2.0-only
// ---- Tabphone v25 unit & bit-exact JIT verification tests ----

test "a64 jit v25: all-base store-to-load & load-to-load forwarding + cross-base alias invalidation" {
    if (!jc.enabled) return error.SkipZigTest;
    const base_va: u64 = 0x10000;
    const data_va: u64 = 0x20000;
    // Exercises:
    //  1) STR X1, [X0, #8] -> LDR X2, [X0, #8] (all-base store->load forward)
    //  2) LDR X3, [X0, #16] -> LDR X4, [X0, #16] (all-base load->load forward)
    //  3) STR X5, [X6, #8] where X6 == X0 (aliased store MUST invalidate X0 entries!)
    //  4) LDR X7, [X0, #8] (MUST reload X5, NOT stale X1!)
    //  5) STP W8, W9, [X0, #32] -> LDP W10, W11, [X0, #32] (32-bit pair forward)
    //  6) STR W12, [X0, #32] -> LDR W13, [X0, #32] (overwrite invalidates old W8)
    //  7) SVC #0
    const prog = [_]u32{
        0xf900_0401, // str x1, [x0, #8]
        0xf940_0402, // ldr x2, [x0, #8]
        0xf940_0803, // ldr x3, [x0, #16]
        0xf940_0804, // ldr x4, [x0, #16]
        0xf900_04c5, // str x5, [x6, #8]  (X6 aliases X0!)
        0xf940_0407, // ldr x7, [x0, #8]  (must see X5!)
        0x2904_2408, // stp w8, w9, [x0, #32]
        0x2944_2c0a, // ldp w10, w11, [x0, #32]
        0xb900_200c, // str w12, [x0, #32]
        0xb940_200d, // ldr w13, [x0, #32]
        0xd400_0001, // svc #0
    };
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    defer jc.clearGlobalCompiled();
    for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
        m.code(base_va, &prog);
        m.mapData(data_va, 1);
        std.mem.writeInt(u64, m.at(data_va)[16..24], 0xdead_beef_cafe_babe, .little);
        m.regs.x[0] = data_va;
        m.regs.x[1] = 0x1122_3344_5566_7788;
        m.regs.x[5] = 0x99aa_bbcc_ddee_ff00;
        m.regs.x[6] = data_va; // intentionally aliased with X0!
        m.regs.x[8] = 0x1234_5678_aaaa_bbbb;
        m.regs.x[9] = 0x8765_4321_cccc_dddd;
        m.regs.x[12] = 0xfeed_face;
    }
    m_jit.cpu.priv.jit.threshold = 1;
    const saved = m_jit.regs;
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(10_000));
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    m_jit.regs = saved;
    std.mem.writeInt(u64, m_jit.at(data_va)[16..24], 0xdead_beef_cafe_babe, .little);
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
    for (0..14) |reg| try t.expectEqual(m_ref.regs.x[reg], m_jit.regs.x[reg]);
    try t.expectEqual(@as(u64, 0x99aa_bbcc_ddee_ff00), m_jit.regs.x[7]);
    try t.expectEqual(@as(u64, 0xfeed_face), m_jit.regs.x[13]);
}

test "a64 jit v25: load-to-load clobbering base or src register invalidates cleanly" {
    if (!jc.enabled) return error.SkipZigTest;
    const base_va: u64 = 0x10000;
    const data_va: u64 = 0x20000;
    const prog = [_]u32{
        0xf940_0001, // ldr x1, [x0, #0]
        0x9100_0421, // add x1, x1, #1
        0xf940_0002, // ldr x2, [x0, #0] (X1 modified -> MUST reload 0x42!)
        0xf940_0400, // ldr x0, [x0, #8] (X0 modified -> MUST invalidate X0 entries!)
        0xf940_0003, // ldr x3, [x0, #0] (MUST load 0x7777 from new X0!)
        0xd400_0001, // svc #0
    };
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    defer jc.clearGlobalCompiled();
    for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
        m.code(base_va, &prog);
        m.mapData(data_va, 1);
        std.mem.writeInt(u64, m.at(data_va)[0..8], 0x42, .little);
        std.mem.writeInt(u64, m.at(data_va)[8..16], data_va + 64, .little);
        std.mem.writeInt(u64, m.at(data_va)[64..72], 0x7777, .little);
        m.regs.x[0] = data_va;
    }
    m_jit.cpu.priv.jit.threshold = 1;
    const saved = m_jit.regs;
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(10_000));
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    m_jit.regs = saved;
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
    try t.expectEqual(@as(u64, 0x43), m_jit.regs.x[1]);
    try t.expectEqual(@as(u64, 0x42), m_jit.regs.x[2]);
    try t.expectEqual(@as(u64, 0x7777), m_jit.regs.x[3]);
    try t.expectEqual(m_ref.regs.x[2], m_jit.regs.x[2]);
    try t.expectEqual(m_ref.regs.x[3], m_jit.regs.x[3]);
}

test "a64 jit v25: acyclic 1-member v2 cluster, 8K chain_cache, and zero-dip page-grow" {
    if (!jc.enabled) return error.SkipZigTest;
    try t.expectEqual(@as(usize, 8192), jc.chain_cache_n);
    try t.expectEqual(@as(usize, 32), @sizeOf(jc.ChainEntry));
    const base_va: u64 = 0x10000;
    const prog = [_]u32{
        // main @ 0x10000:
        0x9400_0004, // bl +16 (0x10010)
        0x9100_0400, // add x0, x0, #1
        0x9400_0002, // bl +8 (0x10010)
        0xd400_0001, // svc #0
        // leaf @ 0x10010:
        0x9100_2800, // add x0, x0, #10
        0xd65f_03c0, // ret
    };
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    defer jc.clearGlobalCompiled();
    for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
        m.code(base_va, &prog);
        m.regs.x[0] = 5;
    }
    m_jit.cpu.priv.jit.threshold = 1;
    const saved = m_jit.regs;
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(10_000));
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    // Run multiple passes to exercise v2 clusters + 8K chain_cache + slot_ic!
    for (0..4) |_| {
        m_jit.regs = saved;
        try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
        try t.expectEqual(@as(u64, 26), m_jit.regs.x[0]);
    }
    try t.expectEqual(m_ref.regs.x[0], m_jit.regs.x[0]);
    try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
}

test "a64 jit v25: page-grow merges dropped sibling cleanly back into unified max_limit region" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    if (!m.cpu.priv.jit.chain) return error.SkipZigTest;
    const base_va: u64 = 0x10000;
    // Three independent blocks on one page (A, B, C).
    const prog = [_]u32{
        // A @ 0x10000
        0xd280_0020, // mov x0, #1
        0xd400_0001, // svc #0
        0x0000_0000,
        0x0000_0000,
        // B @ 0x10010
        0xd280_0040, // mov x0, #2
        0xd400_0001, // svc #0
        0x0000_0000,
        0x0000_0000,
        // C @ 0x10020
        0xd280_0060, // mov x0, #3
        0xd400_0001, // svc #0
    };
    m.code(base_va, &prog);
    m.cpu.priv.jit.threshold = 262144;
    const blk_a = try m.cpu.lookupIn(tier.Blocks, base_va);
    const blk_b = try m.cpu.lookupIn(tier.Blocks, base_va + 0x10);
    const blk_c = try m.cpu.lookupIn(tier.Blocks, base_va + 0x20);
    blk_b.jx.st = 1000;
    blk_c.jx.st = 1000;
    blk_a.jx.st = 1;
    m.regs.pc = base_va;
    try t.expectEqual(mach.EV_SYSCALL, m.run(20));
    const slot_orig = jc.slotOf(blk_a);
    try t.expect(slot_orig != 0);
    try t.expectEqual(slot_orig, jc.slotOf(blk_b));
    try t.expectEqual(slot_orig, jc.slotOf(blk_c));
    // Drop only C and make C hot again: page-grow must reunite A, B, and C in one unified slot!
    jc.drop(m.cpu, blk_c);
    blk_c.jx.st = 1;
    m.regs.pc = base_va + 0x20;
    try t.expectEqual(mach.EV_SYSCALL, m.run(20));
    const slot_new = jc.slotOf(blk_c);
    try t.expect(slot_new != 0);
    try t.expectEqual(slot_new, jc.slotOf(blk_a));
    try t.expectEqual(slot_new, jc.slotOf(blk_b));
}

test "a64 jit v25: 1024-bucket val_epochs isolates unrelated physical pages" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const p1: u64 = 0x0010_0000; // bucket 256
    const p2: u64 = 0x0020_0000; // bucket 512 (would collide mod 256!)
    const e2_before = m.cpu.currentValEpoch(p2);
    m.cpu.bumpValBucket(p1);
    try t.expectEqual(e2_before, m.cpu.currentValEpoch(p2));
    const e1_before = m.cpu.currentValEpoch(p1);
    kwemu.bumpGlobalTlbPage(p2);
    try t.expectEqual(e1_before, m.cpu.currentValEpoch(p1));
    try t.expect(m.cpu.currentValEpoch(p2) != e2_before);
}

test "a64 jit v25: LDP pointer-chasing (Rt == Rn and Rt2 == Rn) never forwards stale base" {
    if (!jc.enabled) return error.SkipZigTest;
    const base_va: u64 = 0x10000;
    const data_va: u64 = 0x20000;
    // Regression test for LDP overwriting its own base register Rn:
    //  1) LDP X0, X1, [X0, #0]  -> overwrites X0 with nodeB; MUST NOT record (X0, 8) -> X1!
    //  2) LDR X2, [X0, #8]      -> MUST load nodeB->field8 (0xBBBB_2222), NOT nodeA->field8 (0xAAAA_1111)!
    //  3) LDP X3, X4, [X4, #0]  -> overwrites X4 with nodeC; MUST NOT record (X4, 0) -> X3!
    //  4) LDR X5, [X4, #0]      -> MUST load nodeC->field0 (0xCCCC_3333), NOT nodeA2->field0 (0xDDDD_4444)!
    //  5) SVC #0
    const prog = [_]u32{
        0xa940_0400, // ldp x0, x1, [x0, #0]
        0xf940_0402, // ldr x2, [x0, #8]
        0xa940_1083, // ldp x3, x4, [x4, #0]
        0xf940_0085, // ldr x5, [x4, #0]
        0xd400_0001, // svc #0
    };
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    defer jc.clearGlobalCompiled();
    for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
        m.code(base_va, &prog);
        m.mapData(data_va, 1);
        // nodeA @ +0: { next = nodeB (+64), val = 0xAAAA_1111 }
        std.mem.writeInt(u64, m.at(data_va)[0..8], data_va + 64, .little);
        std.mem.writeInt(u64, m.at(data_va)[8..16], 0xAAAA_1111, .little);
        // nodeB @ +64: { field0 = 0x1111, field8 = 0xBBBB_2222 }
        std.mem.writeInt(u64, m.at(data_va)[64..72], 0x1111, .little);
        std.mem.writeInt(u64, m.at(data_va)[72..80], 0xBBBB_2222, .little);
        // nodeA2 @ +128: { field0 = 0xDDDD_4444, next = nodeC (+192) }
        std.mem.writeInt(u64, m.at(data_va)[128..136], 0xDDDD_4444, .little);
        std.mem.writeInt(u64, m.at(data_va)[136..144], data_va + 192, .little);
        // nodeC @ +192: { field0 = 0xCCCC_3333, field8 = 0x5555 }
        std.mem.writeInt(u64, m.at(data_va)[192..200], 0xCCCC_3333, .little);
        std.mem.writeInt(u64, m.at(data_va)[200..208], 0x5555, .little);
        m.regs.x[0] = data_va;
        m.regs.x[4] = data_va + 128;
    }
    m_jit.cpu.priv.jit.threshold = 1;
    const saved = m_jit.regs;
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(10_000));
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    m_jit.regs = saved;
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
    try t.expectEqual(@as(u64, 0xBBBB_2222), m_jit.regs.x[2]);
    try t.expectEqual(@as(u64, 0xCCCC_3333), m_jit.regs.x[5]);
    for (0..6) |r| try t.expectEqual(m_ref.regs.x[r], m_jit.regs.x[r]);
}
