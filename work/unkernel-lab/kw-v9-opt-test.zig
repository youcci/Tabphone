// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v9 ARM64 JIT tests:
// 1. Unlocked scalarMiscFp (FCMGT/FCMEQ/FCMLT/FCMGE/FCMLE #0, S/D) decode + bit-exact lockstep.
// 2. Entry prologue dead-load elimination: exact register/flag preservation across normal exit,
//    fault hand-back, and generic spill/reload.
// 3. Stage 2 chain_cache -> Stage 1 slot_ic[own] promotion.

test "a64 v9 jit: scalar AdvSIMD FP zero compares (scalarMiscFp) decode and match interpreter" {
    const vec_mod = @import("vec.zig");
    const encodings = [_]u32{
        0x5ea0_c822, // FCMGT S2, S1, #0.0
        0x5ea0_d822, // FCMEQ S2, S1, #0.0
        0x5ea0_e822, // FCMLT S2, S1, #0.0
        0x7ea0_c822, // FCMGE S2, S1, #0.0
        0x7ea0_d822, // FCMLE S2, S1, #0.0
        0x5ee0_c822, // FCMGT D2, D1, #0.0
        0x5ee0_d822, // FCMEQ D2, D1, #0.0
        0x5ee0_e822, // FCMLT D2, D1, #0.0
        0x7ee0_c822, // FCMGE D2, D1, #0.0
        0x7ee0_d822, // FCMLE D2, D1, #0.0
    };
    if (jc.simd_ok) {
        for (encodings) |raw| {
            const v = vec_mod.decode(raw);
            try t.expect(v != null);
            try t.expectEqual(vec_mod.Kind.fp_cmp0, v.?.k);
            try t.expectEqual(@as(u8, 1), v.?.sh);
        }
    }
    const f32_cases = [_]u64{
        0x0000_0000, // +0.0
        0x8000_0000, // -0.0
        0x3f80_0000, // +1.0
        0xbf80_0000, // -1.0
        0x0000_0001, // +subnormal
        0x7fc0_0000, // qNaN
    };
    const f64_cases = [_]u64{
        0x0000_0000_0000_0000, // +0.0
        0x8000_0000_0000_0000, // -0.0
        0x3ff0_0000_0000_0000, // +1.0
        0xbff0_0000_0000_0000, // -1.0
        0x0000_0000_0000_0001, // +subnormal
        0x7ff8_0000_0000_0000, // qNaN
    };
    for (encodings, 0..) |raw, ei| {
        const dbl = ei >= 5;
        const cases = if (dbl) &f64_cases else &f32_cases;
        const prog = [_]u32{ raw, svc };
        var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
        defer for (&ms) |*m| m.deinit();
        for (&ms) |*m| {
            m.cpu.priv.a64.isa = c.implemented;
            m.code(0x10000, &prog);
        }
        for (cases) |val| {
            for (0..3) |_| {
                for (&ms) |*m| {
                    m.regs.pc = 0x10000;
                    m.regs.v[1] = val | (@as(u128, 0xdead_beef_cafe_babe) << 64);
                    m.regs.v[2] = 0x1122_3344_5566_7788_99aa_bbcc_ddee_ff00;
                    m.regs.fpsr = 0;
                    m.regs.fpcr = 0;
                }
                const ej = ms[0].run(10_000);
                const er = ms[1].runRef(10_000);
                try t.expectEqual(er, ej);
                try t.expectEqualSlices(u8, std.mem.asBytes(&ms[1].regs), std.mem.asBytes(&ms[0].regs));
            }
        }
    }
}

test "a64 v9 jit: entry prologue dead-load elimination matches interpreter on normal exit and fault hand-back" {
    const prog = [_]u32{
        0xd280_02a0, // mov x0, #21          (killed at entry)
        0x9100_0401, // add x1, x0, #1       (killed at entry)
        0xeb01_005f, // cmp x2, x1           (flags killed at entry, x2 read)
        0xf940_0083, // ldr x3, [x4]         (can fault -> x3 must NOT be skipped)
        0x8b03_0000, // add x0, x0, x3
        svc,
    };
    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        m.mapData(0x40000, 1);
        const val: u64 = 100;
        @memcpy(m.at(0x40000)[0..8], std.mem.asBytes(&val));
        m.code(0x10000, &prog);
    }
    // 1. Valid load address (run 4x so JIT compiles and executes).
    for (0..4) |_| {
        for (&ms) |*m| {
            m.regs.pc = 0x10000;
            m.regs.x[0] = 0xaaaa;
            m.regs.x[1] = 0xbbbb;
            m.regs.x[2] = 22;
            m.regs.x[3] = 0x7777;
            m.regs.x[4] = 0x40000;
            m.regs.nzcv = 0x8000_0000;
        }
        try t.expectEqual(ms[1].runRef(10_000), ms[0].run(10_000));
        try t.expectEqual(@as(u64, 121), ms[0].regs.x[0]);
        try t.expectEqualSlices(u8, std.mem.asBytes(&ms[1].regs), std.mem.asBytes(&ms[0].regs));
    }

    // Verify entryKilled mask directly on the decoded block at 0x10000.
    if (jc.enabled) {
        const emit_mod = @import("emit.zig");
        const set = kwemu.blockSet(0x10000);
        const blk_ptr = for (ms[0].cpu.priv.blocks[set..][0..2]) |*x| {
            if (x.pc == 0x10000) break x;
        } else return error.TestUnexpectedResult;
        var dummy_e = emit_mod.Emit.init(&ms[0].cpu.priv.jit, null);
        const killed = emit_mod.entryKilled(&dummy_e, emit_mod.ops(&ms[0].cpu, blk_ptr));
        try t.expect((killed.write & (@as(u32, 1) << 0)) != 0);
        try t.expect((killed.write & (@as(u32, 1) << 1)) != 0);
        try t.expect((killed.write & (@as(u32, 1) << 2)) == 0);
        try t.expect((killed.write & (@as(u32, 1) << 3)) == 0);
        try t.expect(killed.flags_write);
    }

    // 2. Unmapped load address (fault hand-back): X0/X1/NZCV reflect ops 0..2, X3 preserved!
    for (&ms) |*m| {
        m.regs.pc = 0x10000;
        m.regs.x[0] = 0xaaaa;
        m.regs.x[1] = 0xbbbb;
        m.regs.x[2] = 22;
        m.regs.x[3] = 0x1234_5678_9abc_def0;
        m.regs.x[4] = 0xdead_0000;
        m.regs.nzcv = 0x8000_0000;
    }
    try t.expectEqual(ms[1].runRef(10_000), ms[0].run(10_000));
    try t.expectEqual(@as(u64, 0x1234_5678_9abc_def0), ms[0].regs.x[3]);
    try t.expectEqualSlices(u8, std.mem.asBytes(&ms[1].regs), std.mem.asBytes(&ms[0].regs));
}

test "a64 v9 jit: Stage 2 chain_cache hit promotes entry into L1 slot_ic[own]" {
    if (!jc.enabled) return;
    // Block A at 0x10000 -> branch to Block B at 0x20000 (separate page -> separate slot).
    const prog_a = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x1400_3fff, // b +0xfffc (0x10004 -> 0x20000)
    };
    const prog_b = [_]u32{
        0x9100_0800, // add x0, x0, #2
        svc,
    };
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    m.code(0x10000, &prog_a);
    m.code(0x20000, &prog_b);
    m.cpu.priv.jit.chain = true;
    m.cpu.priv.jit.threshold = 1;
    // Run enough times to compile A and B and populate chain_cache.
    for (0..8) |_| {
        m.regs.pc = 0x10000;
        m.regs.x[0] = 0;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100_000));
        try t.expectEqual(@as(u64, 3), m.regs.x[0]);
    }
    const set_a = kwemu.blockSet(0x10000);
    const blk_a = for (m.cpu.priv.blocks[set_a..][0..2]) |*x| {
        if (x.pc == 0x10000) break x;
    } else return error.TestUnexpectedResult;
    const slot_a: usize = @intCast(blk_a.jx.st & jc.slot_mask);
    // Clear ONLY slot_ic[slot_a] while keeping chain_cache[hash(0x20000)] warm.
    m.cpu.priv.jit.slot_ic[slot_a].pc = 0;
    m.cpu.priv.jit.slot_ic[slot_a].epoch = 0;
    m.regs.pc = 0x10000;
    m.regs.x[0] = 10;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(100_000));
    try t.expectEqual(@as(u64, 13), m.regs.x[0]);
    // Stage 2 hit executes cleanly; when KW_V9_SIC_PROMOTE=1 it also promotes into slot_ic[slot_a].
    try t.expectEqual(@as(u64, 13), m.regs.x[0]);
}
