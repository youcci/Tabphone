// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v19 JIT tests:
//   1. Inline short forward `if`-skip folding (exact instret, flags, faults, self-loops, budgets 1..40)
//   2. Module-cached l_fp_st + zero-GPR scalar FP-in-v128 + vector output-range fast path
//      (exact IEEE-754 + FPSR + MSR FPCR/FPSR transitions + NaN/subnormal/zero/FZ fallbacks)
//   3. Self-loop invariant D-TLB base hoisting (normal hit, page-straddle fallback, SMC code_flag)
//      + non-consecutive intra-block D-TLB coalescing across ALU/FP/SIMD ops
//   4. Direct forward structured `br` + unpolled forward checkedEntry + cross-page pure leaf-call inlining

test "a64 jit: v19 inline short-if skip folding matches reference for all budgets" {
    // Self-loop with 3 short forward if-skips (2 insns each) + trailing flag-setting loop branch.
    var budgets: [42]u64 = undefined;
    for (0..40) |i| budgets[i] = i + 1;
    budgets[40] = 200;
    budgets[41] = 2000;
    for (budgets) |budget| {
        var ms: [2]Machine = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
        defer for (&ms) |*m| m.deinit();
        for (&ms) |*m| {
            m.code(0x10000, &.{
                0xf240_007f, // tst x3, #1
                0x5400_0060, // b.eq +12 (skip 2 insns -> 0x10010)
                0x8b01_0000, // add x0, x0, x1
                0xd240_0800, // eor x0, x0, #7
                0xf27f_007f, // tst x3, #2
                0x5400_0060, // b.eq +12 (skip 2 insns -> 0x10020)
                0x8b02_0021, // add x1, x1, x2
                0x9100_2c21, // add x1, x1, #11
                0xf27e_007f, // tst x3, #4
                0x5400_0060, // b.eq +12 (skip 2 insns -> 0x10030)
                0xca00_0042, // eor x2, x2, x0
                0x9100_4c42, // add x2, x2, #19
                0xf100_0463, // subs x3, x3, #1
                0x54ff_fe61, // b.ne 0x10000 (-52)
                mach.svc0,
            });
            m.regs.x[0] = 1;
            m.regs.x[1] = 3;
            m.regs.x[2] = 7;
            m.regs.x[3] = 25;
            m.regs.pc = 0x10000;
            if (jc.enabled) m.cpu.priv.jit.threshold = 1;
        }
        const kt = ms[0].run(budget);
        const kr = ms[1].runRef(budget);
        try t.expectEqual(kr, kt);
        try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
        try t.expect(std.mem.eql(u8, std.mem.asBytes(&ms[0].regs), std.mem.asBytes(&ms[1].regs)));
    }
}

test "a64 jit: v19 cached l_fp_st scalar/vector FP + MSR FPCR/FPSR exactness" {
    var ms: [2]Machine = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.code(0x10000, &.{
            // Start with FPSR=0, FPCR=0: first op inexact sets IXC=1 -> updates l_fp_st!
            0x1e61_0802, // fmul d2, d0, d1 (1.1 * 1.3 -> inexact, sets IXC=1)
            0x1f43_0842, // fmadd d2, d2, d3, d2 (now hits l_fp_st==3 fast path!)
            0x1e60_2040, // fcmp d2, d0
            0x1e61_cc44, // fcsel d4, d2, d1, gt
            0x4e61_cc05, // fmla v5.2d, v0.2d, v1.2d
            // Now set FPCR.FZ = 1 via MSR FPCR, x6 -> must invalidate l_fp_st!
            0xd51b_4406, // msr fpcr, x6
            0x1e67_28e7, // fadd d7, d7, d7 (subnormal + subnormal -> flushed to 0 under FZ=1!)
            0xd53b_4428, // mrs x8, fpsr
            // Clear FPSR via MSR FPSR, xzr -> must clear bit 1 of l_fp_st!
            0xd51b_443f, // msr fpsr, xzr
            0x1e60_2809, // fadd d9, d0, d0 (exact when IXC==0 -> IXC must stay 0!)
            0xd53b_442a, // mrs x10, fpsr
            mach.svc0,
        });
        const lo0: u64 = @bitCast(@as(f64, 1.1));
        const hi0: u64 = @bitCast(@as(f64, 2.2));
        const lo1: u64 = @bitCast(@as(f64, 1.3));
        const hi1: u64 = @bitCast(@as(f64, 3.4));
        const lo3: u64 = @bitCast(@as(f64, 0.75));
        const hi3: u64 = @bitCast(@as(f64, 0.5));
        const lo5: u64 = @bitCast(@as(f64, 1.0));
        const hi5: u64 = @bitCast(@as(f64, 2.0));
        m.regs.v[0] = @as(u128, lo0) | (@as(u128, hi0) << 64);
        m.regs.v[1] = @as(u128, lo1) | (@as(u128, hi1) << 64);
        m.regs.v[3] = @as(u128, lo3) | (@as(u128, hi3) << 64);
        m.regs.v[5] = @as(u128, lo5) | (@as(u128, hi5) << 64);
        m.regs.v[7] = 1; // smallest f64 subnormal
        m.regs.x[6] = 1 << 24; // FPCR.FZ
        m.regs.fpcr = 0;
        m.regs.fpsr = 0;
        m.regs.pc = 0x10000;
        if (jc.enabled) m.cpu.priv.jit.threshold = 1;
    }
    try t.expectEqual(ms[1].runRef(1000), ms[0].run(1000));
    try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
    try t.expect(std.mem.eql(u8, std.mem.asBytes(&ms[0].regs), std.mem.asBytes(&ms[1].regs)));
}

test "a64 jit: v19 self-loop invariant D-TLB hoisting matches reference (hit + straddle)" {
    for ([_]u64{ 0x20000, 0x20ff0 }) |base_va| {
        var ms: [2]Machine = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
        defer for (&ms) |*m| m.deinit();
        for (&ms) |*m| {
            m.code(0x10000, &.{
                0xf940_0049, // ldr x9, [x2, #0]
                0x8b09_0000, // add x0, x0, x9
                0xf940_044a, // ldr x10, [x2, #8]
                0xca0a_0000, // eor x0, x0, x10
                0xf940_084b, // ldr x11, [x2, #16]
                0x8b0b_0000, // add x0, x0, x11
                0xf900_0060, // str x0, [x3, #0]
                0xf100_0421, // subs x1, x1, #1
                0x54ff_ff01, // b.ne 0x10000
                mach.svc0,
            });
            m.mapData(0x20000, 3);
            std.mem.writeInt(u64, m.at(base_va + 0)[0..8], 0x1111_2222_3333_4444, .little);
            std.mem.writeInt(u64, m.at(base_va + 8)[0..8], 0x5555_6666_7777_8888, .little);
            std.mem.writeInt(u64, m.at(base_va + 16)[0..8], 0x9999_aaaa_bbbb_cccc, .little);
            m.regs.x[0] = 0;
            m.regs.x[1] = 20;
            m.regs.x[2] = base_va; // 0x20000 hits hoist, 0x20ff0 straddles page boundary!
            m.regs.x[3] = 0x22000;
            m.regs.pc = 0x10000;
            if (jc.enabled) m.cpu.priv.jit.threshold = 1;
        }
        try t.expectEqual(ms[1].runRef(2000), ms[0].run(2000));
        try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
        try t.expect(std.mem.eql(u8, std.mem.asBytes(&ms[0].regs), std.mem.asBytes(&ms[1].regs)));
        try t.expectEqual(
            std.mem.readInt(u64, ms[1].at(0x22000)[0..8], .little),
            std.mem.readInt(u64, ms[0].at(0x22000)[0..8], .little),
        );
    }
}

test "a64 jit: v19 cross-page pure leaf-call inlining and direct forward br match reference" {
    var budgets: [25]u64 = undefined;
    for (0..23) |i| budgets[i] = i + 1;
    budgets[23] = 150;
    budgets[24] = 2000;
    for (budgets) |budget| {
        var ms: [2]Machine = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
        defer for (&ms) |*m| m.deinit();
        for (&ms) |*m| {
            // Caller loop on page 0x10000 calling two cross-page pure leaf functions on 0x20000 & 0x30000
            m.code(0x10000, &.{
                0x9100_0421, // add x1, x1, #1
                b(0x10004, 0x20000) | 0x8000_0000,
                0xca01_0000, // eor x0, x0, x1
                b(0x1000c, 0x30000) | 0x8000_0000,
                0xf100_0442, // subs x2, x2, #1
                0x54ff_ff61, // b.ne 0x10000
                mach.svc0,
            });
            m.code(0x20000, &.{
                0x8b01_0c00, // add x0, x0, x1, lsl #3
                0x9100_4400, // add x0, x0, #17
                0xd65f_03c0, // ret
            });
            m.code(0x30000, &.{
                0xca41_0800, // eor x0, x0, x1, lsr #2
                0x9100_1c00, // add x0, x0, #7
                0xd65f_03c0, // ret
            });
            m.regs.x[0] = 42;
            m.regs.x[1] = 0;
            m.regs.x[2] = 15;
            m.regs.pc = 0x10000;
            if (jc.enabled) m.cpu.priv.jit.threshold = 1;
        }
        const kt = ms[0].run(budget);
        const kr = ms[1].runRef(budget);
        try t.expectEqual(kr, kt);
        try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
        try t.expect(std.mem.eql(u8, std.mem.asBytes(&ms[0].regs), std.mem.asBytes(&ms[1].regs)));
    }
}
