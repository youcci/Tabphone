// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v10 ARM64 JIT tests:
// 1. LD2R/LD3R/LD4R and LD2..4/ST2..4 single-lane decode + bit-exact lockstep.
// 2. Vector FP16 FABS/FNEG (.4H/.8H) decode + bit-exact lockstep on all edge cases.
// 3. Post-generic() live read-only reload pruning exactness.

test "a64 jit: v10 LD2R/LD3R/LD4R, LD2-4/ST2-4 single-lane, vector FP16 FABS/FNEG, and reload pruning" {
    const v10_vec = @import("vec.zig");

    // LD2R {V0.4S, V1.4S}, [X0] -> Q=1, post=0, L=1, R=1, Rm=0, opcode=110, S=0, size=10, Rn=0, Rt=0
    const ld2r_4s: u32 = 0x4d60_c800;
    // LD3R {V30.8H, V31.8H, V0.8H}, [X1], #6 -> Q=1, post=1, L=1, R=0, Rm=31, opcode=111, S=0, size=01, Rn=1, Rt=30
    const ld3r_8h_post: u32 = 0x4ddf_e43e;
    // LD4R {V4.16B..V7.16B}, [X2] -> Q=1, post=0, L=1, R=1, Rm=0, opcode=111, S=0, size=00, Rn=2, Rt=4
    const ld4r_16b: u32 = 0x4d60_e044;
    // LD2 {V2.S, V3.S}[1], [X0] -> Q=0, post=0, L=1, R=1, Rm=0, opcode=100, S=1, size=00, Rn=0, Rt=2
    const ld2_s1: u32 = 0x0d60_9002;
    // ST2 {V2.S, V3.S}[1], [X3], #8 -> Q=0, post=1, L=0, R=1, Rm=31, opcode=100, S=1, size=00, Rn=3, Rt=2
    const st2_s1_post: u32 = 0x0dbf_9062;
    // LD3 {V12.S, V13.S, V14.S}[1], [X0] -> Q=0, post=0, L=1, R=0, Rm=0, opcode=101, S=1, size=00, Rn=0, Rt=12
    const ld3_s1: u32 = 0x0d40_b00c;
    // ST3 {V12.S, V13.S, V14.S}[1], [X3], #12 -> Q=0, post=1, L=0, R=0, Rm=31, opcode=101, S=1, size=00, Rn=3, Rt=12
    const st3_s1_post: u32 = 0x0d9f_b06c;
    // FABS V10.8H, V8.8H -> 0 1 0 01110 1 1 11100 01111 10 01000 01010 = 0x4ef8_f90a
    const fabs_8h: u32 = 0x4ef8_f90a;
    // FNEG V11.4H, V8.4H -> 0 0 1 01110 1 1 11100 01111 10 01000 01011 = 0x2ef8_f90b
    const fneg_4h: u32 = 0x2ef8_f90b;

    if (jc.simd_ok) {
        const d_ld2r = v10_vec.decode(ld2r_4s) orelse return error.TestUnexpectedResult;
        try t.expectEqual(v10_vec.Kind.ld1r, d_ld2r.k);
        try t.expectEqual(@as(u8, 2), d_ld2r.sh);
        try t.expectEqual(@as(u2, 2), d_ld2r.size);
        try t.expect(d_ld2r.q);

        const d_ld3r = v10_vec.decode(ld3r_8h_post) orelse return error.TestUnexpectedResult;
        try t.expectEqual(v10_vec.Kind.ld1r, d_ld3r.k);
        try t.expectEqual(@as(u8, 3), d_ld3r.sh);
        try t.expectEqual(@as(u64, 6), d_ld3r.imm);

        const d_ld4r = v10_vec.decode(ld4r_16b) orelse return error.TestUnexpectedResult;
        try t.expectEqual(v10_vec.Kind.ld1r, d_ld4r.k);
        try t.expectEqual(@as(u8, 4), d_ld4r.sh);

        const d_ld2s = v10_vec.decode(ld2_s1) orelse return error.TestUnexpectedResult;
        try t.expectEqual(v10_vec.Kind.ld1s, d_ld2s.k);
        try t.expectEqual(@as(u8, 2), d_ld2s.sh);
        try t.expectEqual(@as(u8, 1), d_ld2s.idx[0]);

        const d_st2s = v10_vec.decode(st2_s1_post) orelse return error.TestUnexpectedResult;
        try t.expectEqual(v10_vec.Kind.st1s, d_st2s.k);
        try t.expectEqual(@as(u8, 2), d_st2s.sh);
        try t.expectEqual(@as(u64, 8), d_st2s.imm);

        const d_ld3s = v10_vec.decode(ld3_s1) orelse return error.TestUnexpectedResult;
        try t.expectEqual(v10_vec.Kind.ld1s, d_ld3s.k);
        try t.expectEqual(@as(u8, 3), d_ld3s.sh);

        const d_st3s = v10_vec.decode(st3_s1_post) orelse return error.TestUnexpectedResult;
        try t.expectEqual(v10_vec.Kind.st1s, d_st3s.k);
        try t.expectEqual(@as(u8, 3), d_st3s.sh);
        try t.expectEqual(@as(u64, 12), d_st3s.imm);

        const d_fabs = v10_vec.decode(fabs_8h) orelse return error.TestUnexpectedResult;
        try t.expectEqual(v10_vec.Kind.fp16_un, d_fabs.k);
        try t.expectEqual(@as(u8, 0), d_fabs.x);
        try t.expectEqual(c.Feature.asimdhp, d_fabs.feat.?);

        const d_fneg = v10_vec.decode(fneg_4h) orelse return error.TestUnexpectedResult;
        try t.expectEqual(v10_vec.Kind.fp16_un, d_fneg.k);
        try t.expectEqual(@as(u8, 1), d_fneg.x);
        try t.expect(!d_fneg.q);
    }

    const prog = [_]u32{
        0x8b05_0086, // add x6, x4, x5 (x4, x5 read-only & dead after generic!)
        ld2r_4s,
        ld3r_8h_post,
        ld4r_16b,
        ld2_s1,
        st2_s1_post,
        ld3_s1,
        st3_s1_post,
        fabs_8h,
        fneg_4h,
        0xd503_3bbf, // dmb ish (generic op to trigger reloadAt read-only pruning)
        0x8b06_00c6, // add x6, x6, x6
        svc,
    };

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        m.mapData(0x40000, 1);
        const buf = m.at(0x40000);
        for (0..256) |i| buf[i] = @truncate((i * 37) ^ 0xa5);
        m.code(0x10000, &prog);
    }
    const hvals = [8]u16{ 0x8000, 0xfc00, 0x7e01, 0x8001, 0xbc00, 0x4000, 0xffff, 0x0000 };
    for (0..4) |_| {
        for (&ms) |*m| {
            m.regs.pc = 0x10000;
            m.regs.x[0] = 0x40000;
            m.regs.x[1] = 0x40020;
            m.regs.x[2] = 0x40040;
            m.regs.x[3] = 0x40080;
            m.regs.x[4] = 0x1111_2222;
            m.regs.x[5] = 0x3333_4444;
            m.regs.x[6] = 0;
            m.regs.v[2] = 0xdead_beef_cafe_babe_0123_4567_89ab_cdef;
            m.regs.v[3] = 0xfeed_face_1234_5678_9abc_def0_0011_2233;
            m.regs.v[8] = @bitCast(hvals);
            m.regs.v[10] = 0;
            m.regs.v[11] = ~@as(u128, 0);
            m.regs.v[12] = 0x1122_3344_5566_7788_99aa_bbcc_ddee_ff00;
            m.regs.v[13] = 0xaabb_ccdd_eeff_0011_2233_4455_6677_8899;
            m.regs.v[14] = 0x55aa_55aa_aa55_aa55_1234_5678_9abc_def0;
            m.regs.fpcr = 0;
            m.regs.fpsr = 0;
        }
        const ej = ms[0].run(10_000);
        const er = ms[1].runRef(10_000);
        try t.expectEqual(er, ej);
        try t.expectEqualSlices(u8, std.mem.asBytes(&ms[1].regs), std.mem.asBytes(&ms[0].regs));
        try t.expectEqualSlices(u8, ms[1].at(0x40080)[0..24], ms[0].at(0x40080)[0..24]);
    }
}
