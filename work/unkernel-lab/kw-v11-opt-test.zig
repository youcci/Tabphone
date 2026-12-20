// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v11 ARM64 JIT tests:
// Same-base contiguous range D-TLB coalescing (prologues, epilogues w/ trailing post-index,
// negative offsets, Q-pair copies, precise page-straddle faults, and Rt == Rn termination).

test "a64 jit: v11 same-base range D-TLB batching, epilogue post-index, Q-pairs, and precise page-straddle faults" {
    const prog = [_]u32{
        // Prologue store batch: stp x28,x27,[sp,#-64]! then 3x stp [sp,#16..#48]
        0xa9bc_6ffc, // stp x28, x27, [sp, #-64]!
        0xa901_67fa, // stp x26, x25, [sp, #16]
        0xa902_5ff8, // stp x24, x23, [sp, #32]
        0xa903_7bfd, // stp x29, x30, [sp, #48]
        // Unrolled Q-pair store + load batch
        0xad00_0400, // stp q0, q1, [x0, #0]
        0xad01_0c02, // stp q2, q3, [x0, #32]
        0xad40_1404, // ldp q4, q5, [x0, #0]
        0xad41_1c06, // ldp q6, q7, [x0, #32]
        // Negative offset ldur/stur batch around x1
        0xf81f_0022, // stur x2, [x1, #-16]
        0xf81f_8023, // stur x3, [x1, #-8]
        0xf900_0024, // str  x4, [x1, #0]
        0xf85f_0025, // ldur x5, [x1, #-16]
        0xf85f_8026, // ldur x6, [x1, #-8]
        0xf940_0021, // ldr  x1, [x1, #0] (writes base x1 -> terminates batch cleanly!)
        // Epilogue load batch with trailing post-index writeback
        0xa943_7bfd, // ldp x29, x30, [sp, #48]
        0xa942_5ff8, // ldp x24, x23, [sp, #32]
        0xa941_67fa, // ldp x26, x25, [sp, #16]
        0xa8c4_6ffc, // ldp x28, x27, [sp], #64
        svc,
    };

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        m.mapData(0x40000, 2); // 2 contiguous pages (0x40000..0x42000) to test both in-page and page-straddle!
        m.code(0x10000, &prog);
    }

    // Test 1: Fully inside one page (fast batched path)
    // Test 2: Straddling page boundary 0x41000 (triggers exact handBack fallback before op k!)
    // Test 3: Straddling into unmapped page 0x42000 (precise fault on the exact offending op!)
    const cases = [_]struct { sp: u64, x0: u64, x1: u64 }{
        .{ .sp = 0x40800, .x0 = 0x40200, .x1 = 0x40400 },
        .{ .sp = 0x41020, .x0 = 0x40fe0, .x1 = 0x41008 },
        .{ .sp = 0x41800, .x0 = 0x41fe0, .x1 = 0x40400 },
    };

    for (cases) |tc| {
        for (0..3) |_| {
            for (&ms) |*m| {
                m.regs.pc = 0x10000;
                m.regs.sp = tc.sp;
                m.regs.x[0] = tc.x0;
                m.regs.x[1] = tc.x1;
                m.regs.x[2] = 0x1111_2222_3333_4444;
                m.regs.x[3] = 0x5555_6666_7777_8888;
                m.regs.x[4] = 0x9999_aaaa_bbbb_cccc;
                m.regs.x[5] = 0;
                m.regs.x[6] = 0;
                m.regs.x[23] = 0x23;
                m.regs.x[24] = 0x24;
                m.regs.x[25] = 0x25;
                m.regs.x[26] = 0x26;
                m.regs.x[27] = 0x27;
                m.regs.x[28] = 0x28;
                m.regs.x[29] = 0x29;
                m.regs.x[30] = 0x30;
                m.regs.v[0] = 0x0102_0304_0506_0708_090a_0b0c_0d0e_0f10;
                m.regs.v[1] = 0x1112_1314_1516_1718_191a_1b1c_1d1e_1f20;
                m.regs.v[2] = 0x2122_2324_2526_2728_292a_2b2c_2d2e_2f30;
                m.regs.v[3] = 0x3132_3334_3536_3738_393a_3b3c_3d3e_3f40;
                m.regs.v[4] = 0;
                m.regs.v[5] = 0;
                m.regs.v[6] = 0;
                m.regs.v[7] = 0;
            }
            const ej = ms[0].run(10_000);
            const er = ms[1].runRef(10_000);
            try t.expectEqual(er, ej);
            try t.expectEqualSlices(u8, std.mem.asBytes(&ms[1].regs), std.mem.asBytes(&ms[0].regs));
            try t.expectEqualSlices(u8, ms[1].at(0x40000)[0..4096], ms[0].at(0x40000)[0..4096]);
            try t.expectEqualSlices(u8, ms[1].at(0x41000)[0..4096], ms[0].at(0x41000)[0..4096]);
        }
    }
}
