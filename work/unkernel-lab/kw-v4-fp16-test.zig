// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 v4: FEAT_FP16 scalar and AdvSIMD instructions, FZ16, feature gating, and JIT lockstep" {
    const c64 = @import("../common.zig");
    var m = try mach.Machine.init(t.allocator);
    defer m.deinit();

    // 1. Feature gating: disabling FPHP/ASIMDHP keeps all FP16 encodings ILLEGAL.
    m.cpu.priv.a64.isa &= ~(c64.featureBit(.fphp) | c64.featureBit(.asimdhp));
    for ([_]u32{
        0x1ee2_2820, // fadd h0, h1, h2
        0x1eee_1000, // fmov h0, #1.0
        0x1ee6_0020, // fmov w0, h1
        0x1ee7_0020, // fmov h0, w1
        0x1ee2_0020, // scvtf h0, w1
        0x0f03_fe00, // fmov v0.4h, #1.0
        0x0e42_1420, // fadd v0.4h, v1.4h, v2.4h
        0x0ef8_f820, // fabs v0.4h, v1.4h
        0x0e30_c820, // fmaxnmv h0, v1.4h
        0x5e30_d820, // faddp h0, v1.2h
        0x0f1c_e420, // scvtf v0.4h, v1.4h, #4
        0x0f32_1020, // fmla v0.4h, v1.4h, v2.h[3]
    }) |w| {
        m.code(0x10000, &.{w});
        try t.expectEqual(@as(u32, mach.EV_ILLEGAL), m.run(10));
    }

    // Re-enable full implemented ISA (including FPHP + ASIMDHP).
    m.cpu.priv.a64.isa = c64.implemented;

    // 2. ID_AA64PFR0_EL1 advertises FP=1 (bits 19:16) and AdvSIMD=1 (bits 23:20).
    m.code(0x11000, &.{
        0xd538_0400, // mrs x0, id_aa64pfr0_el1
        0xd420_0000, // brk #0
    });
    _ = m.run(10);
    try t.expectEqual(@as(u64, 1), (m.regs.x[0] >> 16) & 0xf);
    try t.expectEqual(@as(u64, 1), (m.regs.x[0] >> 20) & 0xf);

    // 3. Scalar FP16 arithmetic, FMOV imm/reg/gpr, FCMP, FCSEL, FMADD, FSQRT, conversions.
    // f16 encodings: 1.0 = 0x3c00, 2.0 = 0x4000, 3.0 = 0x4200, 4.0 = 0x4400, 5.0 = 0x4500, -2.0 = 0xc000
    m.regs.x[1] = 0x3c00; // 1.0f16
    m.regs.x[2] = 7;
    m.regs.v[10] = 0x4880; // 9.0f16 -> sqrt = 3.0f16 (0x4200)
    m.code(0x12000, &.{
        0x1ee7_0020, // fmov h0, w1       -> h0 = 1.0 (0x3c00)
        0x1ee0_1001, // fmov h1, #2.0     -> h1 = 2.0 (0x4000)
        0x1ee1_2802, // fadd h2, h0, h1   -> h2 = 3.0 (0x4200)
        0x1ee2_0823, // fmul h3, h1, h2   -> h3 = 6.0 (0x4600)
        0x1fc2_0c24, // fmadd h4, h1, h2, h3 -> 2*3 + 6 = 12.0 (0x4a00)
        0x1ee1_4065, // fneg h5, h3       -> -6.0 (0xc600)
        0x1ee0_c0a6, // fabs h6, h5       -> +6.0 (0x4600)
        0x1ee3_20c0, // fcmp h6, h3       -> EQ (Z=1, C=1)
        0x1ee4_0c47, // fcsel h7, h2, h4, eq -> h2 = 3.0 (0x4200)
        0x1ee2_0048, // scvtf h8, w2      -> 7.0 (0x4700)
        0x1ef8_0089, // fcvtzs w9, h4     -> 12
        0x1ee6_00e3, // fmov w3, h7       -> 0x4200
        0x1ee1_c14b, // fsqrt h11, h10    -> 3.0 (0x4200)
        0xd420_0000, // brk #0
    });
    _ = m.run(50);
    try t.expectEqual(@as(u128, 0x3c00), m.regs.v[0]);
    try t.expectEqual(@as(u128, 0x4000), m.regs.v[1]);
    try t.expectEqual(@as(u128, 0x4200), m.regs.v[2]);
    try t.expectEqual(@as(u128, 0x4600), m.regs.v[3]);
    try t.expectEqual(@as(u128, 0x4a00), m.regs.v[4]);
    try t.expectEqual(@as(u128, 0xc600), m.regs.v[5]);
    try t.expectEqual(@as(u128, 0x4600), m.regs.v[6]);
    try t.expectEqual(@as(u128, 0x4200), m.regs.v[7]);
    try t.expectEqual(@as(u128, 0x4700), m.regs.v[8]);
    try t.expectEqual(@as(u64, 12), m.regs.x[9]);
    try t.expectEqual(@as(u64, 0x4200), m.regs.x[3]);
    try t.expectEqual(@as(u128, 0x4200), m.regs.v[11]);

    // 4. AdvSIMD FP16: FMOV imm .4h/.8h, FADD .4h, FMLA indexed .4h, FMAXV .4h, FADDP H, FCVTZS #4.
    m.regs.v[1] = (@as(u128, 0x4200) << 48) | (@as(u128, 0x4000) << 32) | (@as(u128, 0x3c00) << 16) | 0x3800; // [0.5, 1.0, 2.0, 3.0]
    m.regs.v[2] = (@as(u128, 0x4000) << 48) | (@as(u128, 0x3c00) << 32) | (@as(u128, 0x4000) << 16) | 0x4200; // [3.0, 2.0, 1.0, 2.0] -> h[3] = 2.0
    m.regs.v[3] = 0;
    m.code(0x13000, &.{
        0x0f03_fe00, // fmov v0.4h, #1.0        -> [1, 1, 1, 1]
        0x0e40_1423, // fadd v3.4h, v1.4h, v0.4h -> [1.5, 2.0, 3.0, 4.0]
        0x0f32_1023, // fmla v3.4h, v1.4h, v2.h[3] -> v3 + v1*2 = [2.5, 4.0, 7.0, 10.0]
        0x0e30_f864, // fmaxv h4, v3.4h         -> 10.0 (0x4900)
        0x5e30_d865, // faddp h5, v3.2h         -> 2.5 + 4.0 = 6.5 (0x4680)
        0x0f1c_fc66, // fcvtzs v6.4h, v3.4h, #4 -> [40, 64, 112, 160]
        0xd420_0000, // brk #0
    });
    _ = m.run(50);
    try t.expectEqual(@as(u128, 0x3c00_3c00_3c00_3c00), m.regs.v[0]);
    try t.expectEqual(@as(u128, 0x4900), m.regs.v[4]);
    try t.expectEqual(@as(u128, 0x4680), m.regs.v[5]);
    try t.expectEqual(@as(u128, (@as(u128, 160) << 48) | (@as(u128, 112) << 32) | (@as(u128, 64) << 16) | 40), m.regs.v[6]);

    // 5. FPCR.FZ16 flushes half-precision subnormals (0x0001 -> 0 + IDC) without affecting FCVT.
    m.regs.fpcr = c64.FPCR_FZ16;
    m.regs.fpsr = 0;
    m.regs.v[1] = 0x0001; // smallest positive f16 subnormal
    m.regs.v[2] = 0x3c00; // 1.0f16
    m.code(0x14000, &.{
        0x1ee2_2820, // fadd h0, h1, h2 -> 0 + 1.0 = 1.0 with IDC
        0x1ee2_4023, // fcvt s3, h1     -> FCVT ignores FZ16! exact 2^-24 (0x3380_0000)
        0xd420_0000, // brk #0
    });
    _ = m.run(20);
    try t.expectEqual(@as(u128, 0x3c00), m.regs.v[0]);
    try t.expectEqual(@as(u32, c64.FPSR_IDC), m.regs.fpsr & c64.FPSR_IDC);
    try t.expectEqual(@as(u128, 0x3380_0000), m.regs.v[3]);
}
