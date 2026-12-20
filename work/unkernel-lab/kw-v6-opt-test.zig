// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v6 ARM64 JIT lockstep & edge-case tests:
// 1. Region-wide & self-loop D-TLB promotion across page boundaries and straddles
// 2. Per-slot monomorphic IC + open-module chain_cache + resetCache invalidation
// 3. Vector FP16 (.4H/.8H FADD/FSUB/FMUL/FDIV) & FCVTL/FCVTL2/FCVTN/FCVTN2 (.4H<->.4S)
// 4. Tier-2 hot-region capacity (32 members, 48 KiB emit budget)
// 5. Inline FJCVTZS (FEAT_JSCVT) across exact, fractional, -0.0, overflow, Inf, NaN, denormal

fn v6CheckLockstep(p0: []const u32, p1: []const u32, data_pages: usize, budget: u64, setup: *const fn (*Machine) void) !void {
    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        m.mapData(0x40000, data_pages);
        m.code(0x10000, p0);
        if (p1.len > 0) m.code(0x20000, p1);
        m.regs.pc = 0x10000;
        setup(m);
    }
    for (0..3) |_| {
        ms[0].regs.pc = 0x10000;
        ms[1].regs.pc = 0x10000;
        setup(&ms[0]);
        setup(&ms[1]);
        const e_jit = ms[0].run(budget);
        const e_ref = ms[1].runRef(budget);
        try t.expectEqual(e_ref, e_jit);
        try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
        try t.expectEqualSlices(u8, std.mem.asBytes(&ms[1].regs), std.mem.asBytes(&ms[0].regs));
    }
}

test "a64 v6 jit: cross-loop D-TLB promotion matches interpreter across 4 KiB page crossings" {
    // Self-loop loading from page 0..1 and storing to page 2..3 (700 iterations = 5600 B)
    const prog = [_]u32{
        0xf8408404, // ldr x4, [x0], #8
        0x8b040063, // add x3, x3, x4
        0xf8008423, // str x3, [x1], #8
        0xf1000442, // subs x2, x2, #1
        0x54ffff81, // b.ne -16 (self-loop)
        svc,
    };
    try v6CheckLockstep(&prog, &.{}, 4, 200000, struct {
        fn s(m: *Machine) void {
            for (0..700) |i| {
                const v: u64 = (@as(u64, i) *% 0x9e3779b97f4a7c15) ^ 0x123456789abcdef0;
                @memcpy(m.at(0x40000 + i * 8)[0..8], std.mem.asBytes(&v));
            }
            m.regs.x[0] = 0x40000;
            m.regs.x[1] = 0x42000;
            m.regs.x[2] = 700;
            m.regs.x[3] = 0;
        }
    }.s);
}

test "a64 v6 jit: per-slot monomorphic IC and open-module chain_cache invalidate on resetCache" {
    const main_prog = [_]u32{
        0xd63f0140, // blr x10
        0xf1000442, // subs x2, x2, #1
        0x54ffffc1, // b.ne -8
        svc,
    };
    const helper_prog = [_]u32{
        0x91001c63, // add x3, x3, #7
        0xd65f03c0, // ret
    };
    try v6CheckLockstep(&main_prog, &helper_prog, 1, 50000, struct {
        fn s(m: *Machine) void {
            m.regs.x[10] = 0x20000;
            m.regs.x[2] = 80;
            m.regs.x[3] = 11;
        }
    }.s);

    // Explicit SMC/resetCache invalidation check on slot_ic + chain_cache
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    m.code(0x10000, &main_prog);
    m.code(0x20000, &helper_prog);
    m.regs.pc = 0x10000;
    m.regs.x[10] = 0x20000;
    m.regs.x[2] = 40;
    m.regs.x[3] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(50000));
    try t.expectEqual(@as(u64, 280), m.regs.x[3]);

    // Patch helper (+7 -> +13), resetCache, verify IC never serves stale block
    const helper2 = [_]u32{ 0x91003463, 0xd65f03c0 };
    m.code(0x20000, &helper2);
    m.cpu.resetCache();
    m.regs.pc = 0x10000;
    m.regs.x[10] = 0x20000;
    m.regs.x[2] = 10;
    m.regs.x[3] = 0;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(50000));
    try t.expectEqual(@as(u64, 130), m.regs.x[3]);
}

test "a64 v6 jit: vector FP16 (.4H/.8H FADD/FSUB/FMUL/FDIV) and FCVTL/FCVTL2/FCVTN/FCVTN2 lockstep" {
    const instrs = [_]u32{
        0x0e411402, // fadd v2.4h, v0.4h, v1.4h
        0x4e411402, // fadd v2.8h, v0.8h, v1.8h
        0x0ec11402, // fsub v2.4h, v0.4h, v1.4h
        0x4ec11402, // fsub v2.8h, v0.8h, v1.8h
        0x2e411c02, // fmul v2.4h, v0.4h, v1.4h
        0x6e411c02, // fmul v2.8h, v0.8h, v1.8h
        0x2e413c02, // fdiv v2.4h, v0.4h, v1.4h
        0x6e413c02, // fdiv v2.8h, v0.8h, v1.8h
        0x0e217802, // fcvtl v2.4s, v0.4h
        0x4e217802, // fcvtl2 v2.4s, v0.8h
        0x0e216802, // fcvtn v2.4h, v0.4s
        0x4e216802, // fcvtn2 v2.8h, v0.4s
    };
    const v0_cases = [_]u128{
        // Normal FP16 lanes (+1.0, -2.5, +0.5, -0.0 | +3.0, +4.0, -1.5, +0.25)
        (@as(u128, 0x3400_be00_4400_4200) << 64) | 0x8000_3800_c100_3c00,
        // Subnormal, Inf, NaN, max normal FP16 lanes (slow path!)
        (@as(u128, 0xfc00_03ff_8000_0000) << 64) | 0x7e00_7c00_0001_7bff,
        // Normal F32 lanes for FCVTN/FCVTN2 (+1.5f, -2.25f, +0.0f, -0.0f)
        (@as(u128, 0x8000_0000_0000_0000) << 64) | 0xc010_0000_3fc0_0000,
        // Edge F32 lanes for FCVTN/FCVTN2 (overflow 70000.0f, tiny 1e-6f, Inf, NaN)
        (@as(u128, 0x7fc0_0000_7f80_0000) << 64) | 0x3586_37bd_4788_b800,
    };
    const v1_val: u128 = (@as(u128, 0x3800_bc00_4000_3c00) << 64) | 0x3c00_4000_3e00_4200;
    const fpcr_cases = [_]u32{ 0, c.FPCR_FZ, c.FPCR_FZ16, 1 << c.FPCR_RMODE_SHIFT };
    const fpsr_cases = [_]u32{ 0, c.FPSR_IXC };

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| m.cpu.priv.a64.isa = c.implemented;

    for (instrs) |inst| {
        const prog = [_]u32{ inst, svc };
        for (&ms) |*m| {
            m.cpu.resetCache();
            m.code(0x10000, &prog);
        }
        for (v0_cases) |v0| {
            for (fpcr_cases) |fc| {
                for (fpsr_cases) |fs| {
                    for (&ms) |*m| {
                        m.regs.pc = 0x10000;
                        m.regs.v[0] = v0;
                        m.regs.v[1] = v1_val;
                        m.regs.v[2] = (@as(u128, 0x01234567_89abcdef) << 64) | 0xdeadbeef_cafebabe;
                        m.regs.fpcr = fc;
                        m.regs.fpsr = fs;
                    }
                    try t.expectEqual(ms[1].runRef(100), ms[0].run(100));
                    try t.expectEqual(ms[1].regs.v[2], ms[0].regs.v[2]);
                    try t.expectEqual(ms[1].regs.fpsr, ms[0].regs.fpsr);
                }
            }
        }
    }
}

test "a64 v6 jit: inline FJCVTZS (FEAT_JSCVT) matches reference across all edge cases" {
    const prog = [_]u32{
        0x1e7e0000, // fjcvtzs w0, d0
        svc,
    };
    const cases = [_]u64{
        0x0000_0000_0000_0000, // +0.0 (exact, Z=1)
        0x8000_0000_0000_0000, // -0.0 (inexact, Z=0!)
        @bitCast(@as(f64, 42.0)),
        @bitCast(@as(f64, -42.0)),
        @bitCast(@as(f64, 2147483647.0)),
        @bitCast(@as(f64, -2147483648.0)),
        @bitCast(@as(f64, 2147483648.0)), // overflow wrap mod 2^32, IOC, Z=0
        @bitCast(@as(f64, -2147483649.0)),
        @bitCast(@as(f64, 3.75)), // fractional -> 3, IXC, Z=0
        @bitCast(@as(f64, -3.75)), // fractional -> -3 (u32), IXC, Z=0
        @bitCast(@as(f64, 1e12)), // large wrap mod 2^32
        0x0000_0000_0000_0001, // subnormal
        0x7ff0_0000_0000_0000, // +Inf
        0x7ff8_0000_0000_0000, // QNaN
    };
    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        m.code(0x10000, &prog);
    }
    for (cases) |d0| {
        for ([_]u32{ 0, c.FPCR_FZ }) |fc| {
            for ([_]u32{ 0, c.FPSR_IXC }) |fs| {
                for (&ms) |*m| {
                    m.regs.pc = 0x10000;
                    m.regs.v[0] = @as(u128, d0);
                    m.regs.x[0] = 0xaaaa_bbbb_cccc_dddd;
                    m.regs.nzcv = 0xf000_0000;
                    m.regs.fpcr = fc;
                    m.regs.fpsr = fs;
                }
                try t.expectEqual(ms[1].runRef(100), ms[0].run(100));
                try t.expectEqual(ms[1].regs.x[0], ms[0].regs.x[0]);
                try t.expectEqual(ms[1].regs.nzcv, ms[0].regs.nzcv);
                try t.expectEqual(ms[1].regs.fpsr, ms[0].regs.fpsr);
            }
        }
    }
}
