// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v17 64-bucket val_epochs + complete zero-spill IXC==0 FP tests.

test "a64 jit: v17 64-bucket val_epochs isolates mark eviction & SMC and preserves active tenured blocks across resetNursery" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    if (jc.enabled) m.cpu.priv.jit.threshold = 1;

    // Two code pages in distinct val_epochs buckets (0x10000 -> page 16, 0x11000 -> page 17)
    m.code(0x10000, &.{
        0x9100_0400, // add x0, x0, #1
        mach.svc0,
    });
    m.code(0x11000, &.{
        0x9100_0800, // add x0, x0, #2
        mach.svc0,
    });
    m.regs.x[0] = 0;
    m.regs.pc = 0x10000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    m.regs.pc = 0x11000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(@as(u64, 3), m.regs.x[0]);

    // Locate physical pages for both code pages
    const h0 = @intFromPtr(m.at(0x10000).ptr);
    const h1 = @intFromPtr(m.at(0x11000).ptr);
    const b0 = kwemu.Cpu.valBucket(h0 & ~@as(u64, 0xfff));
    const b1 = kwemu.Cpu.valBucket(h1 & ~@as(u64, 0xfff));
    try t.expect(b0 != b1);

    const e0_before = m.cpu.priv.val_epochs[b0];
    const e1_before = m.cpu.priv.val_epochs[b1];

    // Bumping bucket for page 0 MUST NOT bump bucket for page 1!
    m.cpu.bumpValBucket(h0 & ~@as(u64, 0xfff));
    try t.expect(m.cpu.priv.val_epochs[b0] != e0_before);
    try t.expectEqual(e1_before, m.cpu.priv.val_epochs[b1]);

    // Compile both blocks so they become tenured, then run resetNursery():
    // active tenured blocks with live execGen MUST keep their val_epochs intact!
    for (0..4) |_| {
        m.regs.pc = 0x10000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
        m.regs.pc = 0x11000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    }
    const e0_ten = m.cpu.priv.val_epochs[b0];
    const e1_ten = m.cpu.priv.val_epochs[b1];
    m.cpu.resetNursery();
    try t.expectEqual(e0_ten, m.cpu.priv.val_epochs[b0]);
    try t.expectEqual(e1_ten, m.cpu.priv.val_epochs[b1]);

    // SMC on page 0 must still invalidate page 0 immediately and run the new code!
    m.code(0x10000, &.{
        0x9100_2800, // add x0, x0, #10
        mach.svc0,
    });
    _ = m.cpu.icInvalidate(0x10000);
    const x_before = m.regs.x[0];
    m.regs.pc = 0x10000;
    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(20));
    try t.expectEqual(x_before + 10, m.regs.x[0]);
}

test "a64 jit: v17 IXC==0 vector FMLA/FMLS, FDIV, FSQRT, SCVTF/UCVTF & scalar f32 FMADD / f64 FDIV/FSQRT match reference" {
    const fa = @import("../fparith.zig");
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    if (jc.enabled) m.cpu.priv.jit.threshold = 1;

    // 1. Vector 4S FMLA, FMLS, FDIV, FSQRT, SCVTF, UCVTF with IXC == 0 (exact vs inexact lanes)
    const v_prog = [_]u32{
        0x4e21_cc02, // fmla  v2.4s, v0.4s, v1.4s   (v2 += v0 * v1)
        0x4ea1_cc03, // fmls  v3.4s, v0.4s, v1.4s   (v3 -= v0 * v1)
        0x6e21_fc04, // fdiv  v4.4s, v0.4s, v1.4s
        0x6ea1_f805, // fsqrt v5.4s, v0.4s
        0x4e21_d8c6, // scvtf v6.4s, v6.4s
        0x6e21_d8e7, // ucvtf v7.4s, v7.4s
        mach.svc0,
    };
    m.code(0x14000, &v_prog);

    const exact_v0 = [4]u32{ @bitCast(@as(f32, 4.0)), @bitCast(@as(f32, 9.0)), @bitCast(@as(f32, 16.0)), @bitCast(@as(f32, 0.0)) };
    const exact_v1 = [4]u32{ @bitCast(@as(f32, 2.0)), @bitCast(@as(f32, 3.0)), @bitCast(@as(f32, 4.0)), @bitCast(@as(f32, 2.0)) };
    const exact_d = [4]u32{ @bitCast(@as(f32, 1.0)), @bitCast(@as(f32, 2.0)), @bitCast(@as(f32, 3.0)), @bitCast(@as(f32, 0.0)) };
    const exact_i = [4]u32{ 0, 1, 0x0100_0000, @bitCast(@as(i32, -16777216)) };
    const exact_u = [4]u32{ 0, 42, 0x0100_0000, 0x8000_0000 };

    const inexact_v0 = [4]u32{ @bitCast(@as(f32, 1.0)), @bitCast(@as(f32, 2.0)), @bitCast(@as(f32, 1.0e20)), @bitCast(@as(f32, 3.0)) };
    const inexact_v1 = [4]u32{ @bitCast(@as(f32, 3.0)), @bitCast(@as(f32, 7.0)), @bitCast(@as(f32, 1.0)), @bitCast(@as(f32, 5.0)) };
    const inexact_d = [4]u32{ @bitCast(@as(f32, 1.0)), @bitCast(@as(f32, 1.0)), @bitCast(@as(f32, 1.0)), @bitCast(@as(f32, 0.25)) };
    const inexact_i = [4]u32{ 0x0100_0001, @bitCast(@as(i32, -0x0100_0001)), 0x7fff_ffff, 0x8000_0000 };
    const inexact_u = [4]u32{ 0x0100_0001, 0xffff_ffff, 123456789, 0x8000_0001 };

    const cases = [_]struct {
        a: [4]u32,
        b: [4]u32,
        d: [4]u32,
        si: [4]u32,
        ui: [4]u32,
    }{
        .{ .a = exact_v0, .b = exact_v1, .d = exact_d, .si = exact_i, .ui = exact_u },
        .{ .a = inexact_v0, .b = inexact_v1, .d = inexact_d, .si = inexact_i, .ui = inexact_u },
    };

    for (cases) |tc| {
        for ([_]u32{ 0, c.FPCR_FZ, 1 << c.FPCR_RMODE_SHIFT }) |fc| {
            for ([_]u32{ 0, c.FPSR_IXC }) |init_fpsr| {
                // Warm + compiled passes
                for (0..3) |_| {
                    m.regs.fpcr = fc;
                    m.regs.fpsr = init_fpsr;
                    m.regs.v[0] = c.fromLanes(u32, tc.a);
                    m.regs.v[1] = c.fromLanes(u32, tc.b);
                    m.regs.v[2] = c.fromLanes(u32, tc.d);
                    m.regs.v[3] = c.fromLanes(u32, tc.d);
                    m.regs.v[6] = c.fromLanes(u32, tc.si);
                    m.regs.v[7] = c.fromLanes(u32, tc.ui);
                    m.regs.pc = 0x14000;
                    try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(40));

                    var fl: u32 = init_fpsr;
                    var e2: [4]u32 = undefined;
                    var e3: [4]u32 = undefined;
                    var e4: [4]u32 = undefined;
                    var e5: [4]u32 = undefined;
                    var e6: [4]u32 = undefined;
                    var e7: [4]u32 = undefined;
                    const rm = fa.fpcrRounding(fc);
                    for (0..4) |k| {
                        e2[k] = fa.mulAdd(u32, tc.d[k], tc.a[k], tc.b[k], fc, &fl);
                        e3[k] = fa.mulAdd(u32, tc.d[k], tc.a[k] ^ 0x8000_0000, tc.b[k], fc, &fl);
                        e4[k] = fa.div(u32, tc.a[k], tc.b[k], fc, &fl);
                        e5[k] = fa.sqrt(u32, tc.a[k], fc, &fl);
                        e6[k] = fa.fromFixed(u32, tc.si[k], 32, 0, false, rm, fc, &fl);
                        e7[k] = fa.fromFixed(u32, tc.ui[k], 32, 0, true, rm, fc, &fl);
                    }
                    try t.expectEqual(c.fromLanes(u32, e2), m.regs.v[2]);
                    try t.expectEqual(c.fromLanes(u32, e3), m.regs.v[3]);
                    try t.expectEqual(c.fromLanes(u32, e4), m.regs.v[4]);
                    try t.expectEqual(c.fromLanes(u32, e5), m.regs.v[5]);
                    try t.expectEqual(c.fromLanes(u32, e6), m.regs.v[6]);
                    try t.expectEqual(c.fromLanes(u32, e7), m.regs.v[7]);
                    try t.expectEqual(fl, m.regs.fpsr);
                }
            }
        }
    }

    // 2. Vector 2D FDIV/FSQRT + Scalar f64 FDIV/FSQRT + Scalar f32 FMADD/FMSUB/FNMADD/FNMSUB with IXC == 0
    const s_prog = [_]u32{
        0x6e61_fc02, // fdiv  v2.2d, v0.2d, v1.2d
        0x6ee1_f803, // fsqrt v3.2d, v0.2d
        0x1e61_1804, // fdiv  d4, d0, d1
        0x1e61_c005, // fsqrt d5, d0
        0x1f07_20c8, // fmadd  s8, s6, s7, s8
        0x1f07_a4c9, // fmsub  s9, s6, s7, s9
        0x1f27_28ca, // fnmadd s10, s6, s7, s10
        0x1f27_accb, // fnmsub s11, s6, s7, s11
        mach.svc0,
    };
    m.code(0x15000, &s_prog);
    const d_cases = [_]struct { a: [2]u64, b: [2]u64, fn_: f32, fm: f32, fa_: f32 }{
        // All exact -> FPSR.IXC must remain 0!
        .{
            .a = .{ @bitCast(@as(f64, 9.0)), @bitCast(@as(f64, 16.0)) },
            .b = .{ @bitCast(@as(f64, 3.0)), @bitCast(@as(f64, 4.0)) },
            .fn_ = 3.0,
            .fm = 4.0,
            .fa_ = 5.0,
        },
        // Inexact f64 div/sqrt + inexact f32 fma -> FPSR.IXC must become set!
        .{
            .a = .{ @bitCast(@as(f64, 2.0)), @bitCast(@as(f64, 3.0)) },
            .b = .{ @bitCast(@as(f64, 3.0)), @bitCast(@as(f64, 7.0)) },
            .fn_ = 1.0e20,
            .fm = 1.0,
            .fa_ = 1.0,
        },
    };
    for (d_cases) |tc| {
        for ([_]u32{ 0, c.FPSR_IXC }) |init_fpsr| {
            for (0..3) |_| {
                m.regs.fpcr = 0;
                m.regs.fpsr = init_fpsr;
                m.regs.v[0] = c.fromLanes(u64, tc.a);
                m.regs.v[1] = c.fromLanes(u64, tc.b);
                const sn: u32 = @bitCast(tc.fn_);
                const sm: u32 = @bitCast(tc.fm);
                const sa: u32 = @bitCast(tc.fa_);
                m.regs.v[6] = sn;
                m.regs.v[7] = sm;
                m.regs.v[8] = sa;
                m.regs.v[9] = sa;
                m.regs.v[10] = sa;
                m.regs.v[11] = sa;
                m.regs.pc = 0x15000;
                try t.expectEqual(@as(u32, mach.EV_SYSCALL), m.run(40));

                var fl: u32 = init_fpsr;
                var ed2: [2]u64 = undefined;
                var ed3: [2]u64 = undefined;
                for (0..2) |k| {
                    ed2[k] = fa.div(u64, tc.a[k], tc.b[k], 0, &fl);
                    ed3[k] = fa.sqrt(u64, tc.a[k], 0, &fl);
                }
                const e4 = fa.div(u64, tc.a[0], tc.b[0], 0, &fl);
                const e5 = fa.sqrt(u64, tc.a[0], 0, &fl);
                const e8 = fa.mulAdd(u32, sa, sn, sm, 0, &fl);
                const e9 = fa.mulAdd(u32, sa, sn ^ 0x8000_0000, sm, 0, &fl);
                const e10 = fa.mulAdd(u32, sa ^ 0x8000_0000, sn ^ 0x8000_0000, sm, 0, &fl);
                const e11 = fa.mulAdd(u32, sa ^ 0x8000_0000, sn, sm, 0, &fl);
                try t.expectEqual(c.fromLanes(u64, ed2), m.regs.v[2]);
                try t.expectEqual(c.fromLanes(u64, ed3), m.regs.v[3]);
                try t.expectEqual(@as(u128, e4), m.regs.v[4]);
                try t.expectEqual(@as(u128, e5), m.regs.v[5]);
                try t.expectEqual(@as(u128, e8), m.regs.v[8]);
                try t.expectEqual(@as(u128, e9), m.regs.v[9]);
                try t.expectEqual(@as(u128, e10), m.regs.v[10]);
                try t.expectEqual(@as(u128, e11), m.regs.v[11]);
                try t.expectEqual(fl, m.regs.fpsr);
            }
        }
    }
}
