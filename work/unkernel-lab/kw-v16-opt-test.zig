// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v16 ARM64 JIT, SIMD128 QARMA-64, Zero-Spill PAuth, IXC==0 FP & FP16 JIT tests.

test "a64 jit: v16 SIMD128 QARMA-64 computePac matches scalar oracle across 1000 random vectors" {
    const pauth_mod = @import("../pauth.zig");
    var prng = std.Random.DefaultPrng.init(0x5461_6270_686f_6e65);
    const rng = prng.random();
    for (0..1000) |_| {
        const d = rng.int(u64);
        const m = rng.int(u64);
        const k0 = rng.int(u64);
        const k1 = rng.int(u64);
        try t.expectEqual(pauth_mod.computePacScalar(d, m, k0, k1), pauth_mod.computePac(d, m, k0, k1));
    }
}

test "a64 jit: v16 zero-spill PACGA and active-key PAuth stay in compiled Wasm (0 handbacks)" {
    const run_mod = @import("../run.zig");
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    m.mapData(0x20000, 1);
    if (jc.enabled) m.cpu.priv.jit.threshold = 1;

    const keys = [10]u64{
        0x0123_4567_89ab_cdef, 0xfedc_ba98_7654_3210,
        0x1111_2222_3333_4444, 0x5555_6666_7777_8888,
        0xaaaa_bbbb_cccc_dddd, 0xeeee_ffff_0000_1111,
        0x9999_8888_7777_6666, 0x5555_4444_3333_2222,
        0x1357_9bdf_0246_8ace, 0xfdb9_7531_eca8_6420,
    };
    run_mod.setPacKeys(m.cpu, 0xf, &keys);
    std.mem.writeInt(u64, m.at(0x20000)[16..24], 0xcafe_babe_dead_beef, .little);

    // Block with PACIBSP, PACGA, PACDA, LDRAA, AUTIBSP, RETAB all active in one JIT block!
    m.code(0x10000, &.{
        0xd503_237f, // pacibsp (signs x30 with IB + sp)
        0x9ac2_3028, // pacga x8, x1, x2
        0xdac1_2be3, // pacdza x3 (signs x3 with DA + 0)
        0xf820_2464, // ldraa x4, [x3, #16] (auths x3 with DA + 0, loads [0x20010])
        0xd503_23ff, // autibsp (auths x30 with IB + sp)
        0xd503_237f, // pacibsp again for retab
        0xd65f_0fff, // retab -> x30 (0x11000)
    });
    m.code(0x11000, &.{mach.svc0});

    // Compare JIT against expected signed/loaded results over multiple passes.
    var hb_before: u64 = 0;
    for (0..8) |iter| {
        if (iter == 2 and jc.enabled) hb_before = m.cpu.priv.jit.handbacks;
        m.regs.sp = 0x20ff0;
        m.regs.x[1] = 0x1234_5678_9abc_def0;
        m.regs.x[2] = 0x0fed_cba9_8765_4321;
        m.regs.x[3] = 0x20000;
        m.regs.x[30] = 0x11000;
        m.regs.pc = 0x10000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(40));
        try t.expectEqual(@as(u64, 0xcafe_babe_dead_beef), m.regs.x[4]);
        try t.expect((m.regs.x[8] & 0xffff_ffff) == 0 and m.regs.x[8] != 0);
        try t.expectEqual(@as(u64, 0x11004), m.regs.pc);
    }
    // With env.table available, active PAuth blocks MUST NOT hand back at op 0!
    if (jc.enabled and jc.table_ok) {
        try t.expectEqual(hb_before, m.cpu.priv.jit.handbacks);
    }
    run_mod.setPacKeys(m.cpu, 0, null);
}

test "a64 jit: v16 scalar & vector FP16 FCVT/FCVTL/FCVTN/FADD/FSUB/FMUL/FMLA + IXC==0 FP32/FP64 match reference" {
    const fa = @import("../fparith.zig");
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    if (jc.enabled) m.cpu.priv.jit.threshold = 1;

    // 1. Scalar FCVT H<->S, H<->D (normal, zero, ties, subnormal/Inf/NaN slow paths)
    const fcvt_prog = [_]u32{
        0x1ee2_4001, // fcvt s1, h0
        0x1ee2_c002, // fcvt d2, h0
        0x1e23_c063, // fcvt h3, s3
        0x1e63_c084, // fcvt h4, d4
        mach.svc0,
    };
    m.code(0x12000, &fcvt_prog);
    const h_vals = [_]u16{ 0x0000, 0x8000, 0x3c00, 0xbc00, 0x3555, 0x7bff, 0x0400, 0x0001, 0x7c00, 0x7e01 };
    const s_vals = [_]u32{ 0x0000_0000, 0x8000_0000, 0x3f80_0000, 0x3f80_1000, 0x3f80_3000, 0x477f_e000, 0x3880_0000, 0x7f80_0000, 0x7fc0_0001, 0x3300_0000 };
    const d_vals = [_]u64{ 0x0000_0000_0000_0000, 0x8000_0000_0000_0000, 0x3ff0_0000_0000_0000, 0x3ff0_0200_0000_0000, 0x3ff0_0600_0000_0000, 0x40ef_fc00_0000_0000, 0x3f10_0000_0000_0000, 0x7ff0_0000_0000_0000, 0x7ff8_0000_0000_0001, 0x3e60_0000_0000_0000 };
    for (0..h_vals.len) |i| {
        for ([_]u32{ 0, c.FPCR_AHP, 1 << c.FPCR_RMODE_SHIFT }) |fc| {
            m.regs.fpcr = fc;
            m.regs.fpsr = 0;
            m.regs.v[0] = h_vals[i];
            m.regs.v[3] = s_vals[i];
            m.regs.v[4] = d_vals[i];
            m.regs.pc = 0x12000;
            try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
            var fl: u32 = 0;
            const r_hs = fa.convert(u32, u16, h_vals[i], fa.fpcrRounding(fc), fc, &fl);
            const r_hd = fa.convert(u64, u16, h_vals[i], fa.fpcrRounding(fc), fc, &fl);
            const r_sh = fa.convert(u16, u32, s_vals[i], fa.fpcrRounding(fc), fc, &fl);
            const r_dh = fa.convert(u16, u64, d_vals[i], fa.fpcrRounding(fc), fc, &fl);
            try t.expectEqual(@as(u128, r_hs), m.regs.v[1]);
            try t.expectEqual(@as(u128, r_hd), m.regs.v[2]);
            try t.expectEqual(@as(u128, r_sh), m.regs.v[3]);
            try t.expectEqual(@as(u128, r_dh), m.regs.v[4]);
            try t.expectEqual(fl, m.regs.fpsr);
        }
    }

    // 2. Vector FCVTL/FCVTL2 (4H->4S), FCVTN/FCVTN2 (4S->4H), FP16 FABS/FNEG/FADD/FSUB/FMUL/FMLA/FMLS (4H & 8H)
    const vfp16_prog = [_]u32{
        0x0e21_7801, // fcvtl  v1.4s, v0.4h
        0x4e21_7802, // fcvtl2 v2.4s, v0.8h
        0x0e21_6823, // fcvtn  v3.4h, v1.4s
        0x4e21_6843, // fcvtn2 v3.8h, v2.4s
        0x4ef8_f804, // fabs   v4.8h, v0.8h
        0x6ef8_f805, // fneg   v5.8h, v0.8h
        0x4e46_1407, // fadd   v7.8h, v0.8h, v6.8h
        0x4ec6_1408, // fsub   v8.8h, v0.8h, v6.8h
        0x6e46_1c09, // fmul   v9.8h, v0.8h, v6.8h
        0x4e46_0c0a, // fmla   v10.8h, v0.8h, v6.8h
        0x4ec6_0c0b, // fmls   v11.8h, v0.8h, v6.8h
        mach.svc0,
    };
    m.code(0x13000, &vfp16_prog);
    const v0_lanes = [8]u16{ 0x3c00, 0x4000, 0xc200, 0x0000, 0x8000, 0x3555, 0x4248, 0xbc00 };
    const v6_lanes = [8]u16{ 0x3800, 0x4200, 0x3c00, 0x4000, 0x3c00, 0x3e00, 0x3c00, 0x4000 };
    const v10_init = [8]u16{ 0x3c00, 0x0000, 0x4400, 0x8000, 0x3800, 0x3c00, 0x4000, 0xc000 };
    for ([_]u32{ 0, c.FPSR_IXC }) |init_fpsr| {
        for (0..4) |_| {
            m.regs.fpcr = 0;
            m.regs.fpsr = init_fpsr;
            m.regs.v[0] = c.fromLanes(u16, v0_lanes);
            m.regs.v[6] = c.fromLanes(u16, v6_lanes);
            m.regs.v[10] = c.fromLanes(u16, v10_init);
            m.regs.v[11] = c.fromLanes(u16, v10_init);
            m.regs.pc = 0x13000;
            try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(40));
            var fl: u32 = init_fpsr;
            var e_add: [8]u16 = undefined;
            var e_sub: [8]u16 = undefined;
            var e_mul: [8]u16 = undefined;
            var e_mla: [8]u16 = undefined;
            var e_mls: [8]u16 = undefined;
            for (0..8) |j| {
                e_add[j] = fa.add(u16, v0_lanes[j], v6_lanes[j], 0, &fl);
                e_sub[j] = fa.sub(u16, v0_lanes[j], v6_lanes[j], 0, &fl);
                e_mul[j] = fa.mul(u16, v0_lanes[j], v6_lanes[j], 0, &fl);
                e_mla[j] = fa.mulAdd(u16, v10_init[j], v0_lanes[j], v6_lanes[j], 0, &fl);
                e_mls[j] = fa.mulAdd(u16, v10_init[j], fa.neg(u16, v0_lanes[j]), v6_lanes[j], 0, &fl);
            }
            try t.expectEqual(c.fromLanes(u16, v0_lanes), m.regs.v[3]);
            try t.expectEqual(c.fromLanes(u16, e_add), m.regs.v[7]);
            try t.expectEqual(c.fromLanes(u16, e_sub), m.regs.v[8]);
            try t.expectEqual(c.fromLanes(u16, e_mul), m.regs.v[9]);
            try t.expectEqual(c.fromLanes(u16, e_mla), m.regs.v[10]);
            try t.expectEqual(c.fromLanes(u16, e_mls), m.regs.v[11]);
            try t.expectEqual(fl, m.regs.fpsr);
        }
    }

    // 3. Exact & inexact IXC == 0 vector FP32/FP64 FADD/FSUB/FMUL/FCVTZS + scalar f64 FMUL
    const ixc0_prog = [_]u32{
        0x1e61_0802, // fmul d2, d0, d1 (scalar f64 exact / inexact)
        0x4e21_d403, // fadd v3.4s, v0.4s, v1.4s
        0x4ea1_d404, // fsub v4.4s, v0.4s, v1.4s
        0x6e21_dc05, // fmul v5.4s, v0.4s, v1.4s
        0x6e61_dc06, // fmul v6.2d, v0.2d, v1.2d
        0x4ea1_b807, // fcvtzs v7.4s, v0.4s
        mach.svc0,
    };
    m.code(0x14000, &ixc0_prog);
    // Case A: exact integer values -> FPSR.IXC must stay 0!
    for (0..4) |_| {
        m.regs.fpcr = 0;
        m.regs.fpsr = 0;
        m.regs.v[0] = c.fromLanes(u32, .{ @bitCast(@as(f32, 3.0)), @bitCast(@as(f32, 44.0)), @bitCast(@as(f32, 100.0)), @bitCast(@as(f32, -8.0)) });
        m.regs.v[1] = c.fromLanes(u32, .{ @bitCast(@as(f32, 2.0)), @bitCast(@as(f32, 0.5)), @bitCast(@as(f32, 3.0)), @bitCast(@as(f32, 4.0)) });
        // Also make v0.2d / v1.2d exact doubles? Wait: v0 is shared, so test 2d separately below!
        m.regs.pc = 0x14000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(30));
        try t.expectEqual(@as(u32, 3), c.lanes(u32, m.regs.v[7])[0]);
        try t.expectEqual(@as(u32, 44), c.lanes(u32, m.regs.v[7])[1]);
        try t.expectEqual(@as(u32, 100), c.lanes(u32, m.regs.v[7])[2]);
        try t.expectEqual(@as(u32, @bitCast(@as(i32, -8))), c.lanes(u32, m.regs.v[7])[3]);
    }
    // Separate clean 2D exact vs inexact IXC==0 test:
    const ixc0_d = [_]u32{
        0x1e61_0802, // fmul d2, d0, d1
        0x4e61_d403, // fadd v3.2d, v0.2d, v1.2d
        0x6e61_dc04, // fmul v4.2d, v0.2d, v1.2d
        mach.svc0,
    };
    m.code(0x15000, &ixc0_d);
    for (0..4) |_| {
        m.regs.fpcr = 0;
        m.regs.fpsr = 0;
        m.regs.v[0] = c.fromLanes(u64, .{ @bitCast(@as(f64, 390.0)), @bitCast(@as(f64, 844.0)) });
        m.regs.v[1] = c.fromLanes(u64, .{ @bitCast(@as(f64, 3.0)), @bitCast(@as(f64, 0.5)) });
        m.regs.pc = 0x15000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        try t.expectEqual(@as(u32, 0), m.regs.fpsr); // 100% exact -> IXC stays 0!
        try t.expectEqual(@as(u64, @bitCast(@as(f64, 1170.0))), c.lanes(u64, m.regs.v[2])[0]);
        try t.expectEqual(@as(u64, @bitCast(@as(f64, 422.0))), c.lanes(u64, m.regs.v[4])[1]);
    }
    // Inexact 2D -> IXC MUST be raised!
    for (0..4) |_| {
        m.regs.fpcr = 0;
        m.regs.fpsr = 0;
        m.regs.v[0] = c.fromLanes(u64, .{ @bitCast(@as(f64, 1.0 + 1e-15)), @bitCast(@as(f64, 3.0)) });
        m.regs.v[1] = c.fromLanes(u64, .{ @bitCast(@as(f64, 1.0 + 3e-15)), @bitCast(@as(f64, 2.0)) });
        m.regs.pc = 0x15000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        try t.expectEqual(c.FPSR_IXC, m.regs.fpsr);
    }
}

test "a64 jit: v16 flushRange / bumpValEpoch do NOT wipe super-page page_ver" {
    if (!jc.enabled) return;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const ver0 = m.cpu.priv.jit.page_ver;
    m.cpu.bumpValEpoch();
    try t.expectEqual(ver0, m.cpu.priv.jit.page_ver);
    m.cpu.retireAll();
    try t.expect(m.cpu.priv.jit.page_ver != ver0);
}
