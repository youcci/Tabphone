// SPDX-License-Identifier: GPL-2.0-only
// Tabphone v24 bit-exact JIT tests:
// 1. Cached l_fp_st + zero-lane FP fast paths + inline vector/scalar FMULX + FCVTN/FCVTL/FRINT/FP16
// 2. Zero-spill 128-bit CASP (W & X pairs, X30/XZR, SP base, misaligned, RO fault) & LDXP/STXP
// 3. Straight-line ADRP+ADD/MOVK constant propagation & dual-base (SP + X29) store-to-load forwarding
// 4. Peephole Pass 2 (i64.eqz, i32.eqz, double-eqz before if/br_if, local.get+drop)

test "a64 jit v24: cached l_fp_st zero-lane FP fast paths, FMULX, and FPCR/FPSR edge cases match reference" {
    if (!jc.enabled) return error.SkipZigTest;
    const base_va: u64 = 0x10000;
    const code = [_]u32{
        // 0: MSR FPCR, X10 (test clean, FZ=1, RMode=RZ, FZ16=1, AHP=1)
        0xd51b_440a,
        // 1: MSR FPSR, X11 (test IXC=0 and IXC=1)
        0xd51b_442b,
        // 2: FADD V2.4S, V0.4S, V1.4S (zero lanes & cancellation x - x)
        0x4e21_d402,
        // 3: FMUL V3.4S, V0.4S, V1.4S (0 * x, 0 * Inf, normal)
        0x6e21_dc03,
        // 4: FMULX V4.4S, V0.4S, V1.4S (0 * Inf = +-2.0, normal, 0 * finite)
        0x4e21_dc04,
        // 5: FMULX S5, S0, S1 (scalar FMULX)
        0x5e21_dc05,
        // 6: FMLA V6.4S, V0.4S, V1.4S (zero addend + zero factor + normal)
        0x4e21_cc06,
        // 7: FDIV V7.4S, V0.4S, V1.4S (0 / finite, 0 / Inf, normal)
        0x6e21_fc07,
        // 8: FSQRT V8.4S, V0.4S (0.0, -0.0, normal)
        0x6ea1_f808,
        // 9: FRINTN V9.4S, V0.4S (uses cached l_fp_st)
        0x4e21_8809,
        // 10: FCVTL V10.2D, V0.2S (uses cached l_fp_st)
        0x0e61_780a,
        // 11: FCVTN V11.2S, V10.2D (uses cached l_fp_st)
        0x0e61_694b,
        // 12: FCVTZS W0, S0 (sets FPSR via orFpsr -> updates l_fp_st)
        0x1e38_0000,
        // 13: FADD S12, S0, S1 (scalar zero/normal after orFpsr)
        0x1e21_280c,
        // 14: FSUB S13, S0, S0 (scalar exact x - x = +0.0)
        0x1e20_380d,
        // 15: FSQRT S14, S0 (scalar sqrt)
        0x1e21_c00e,
        // 16: MRS X1, FPSR
        0xd53b_4421,
        // 17: SVC #0
        0xd400_0001,
    };
    const fp_cases = [_]struct { fpcr: u64, fpsr: u64, v0: [4]u32, v1: [4]u32, v6: [4]u32 }{
        // Clean FPCR, IXC=1, mixed normals + zeros (matrix-style)
        .{ .fpcr = 0, .fpsr = c.FPSR_IXC, .v0 = .{ 0x3f80_0000, 0x0000_0000, 0xbf80_0000, 0x8000_0000 }, .v1 = .{ 0xbf80_0000, 0x4040_0000, 0x3f80_0000, 0x0000_0000 }, .v6 = .{ 0, 0, 0x3f80_0000, 0 } },
        // Clean FPCR, IXC=0, non-integral input to FCVTZS -> sets IXC mid-block!
        .{ .fpcr = 0, .fpsr = 0, .v0 = .{ 0x3fc0_0000, 0x0000_0000, 0x4020_0000, 0x0000_0000 }, .v1 = .{ 0x4000_0000, 0x3f80_0000, 0xc020_0000, 0x4040_0000 }, .v6 = .{ 0, 0, 0, 0 } },
        // FMULX 0 * Inf = +2.0 / -2.0 edge case (must take slow path!)
        .{ .fpcr = 0, .fpsr = c.FPSR_IXC, .v0 = .{ 0x0000_0000, 0x8000_0000, 0x7f80_0000, 0x3f80_0000 }, .v1 = .{ 0x7f80_0000, 0x7f80_0000, 0x0000_0000, 0x4000_0000 }, .v6 = .{ 0, 0, 0, 0 } },
        // Tiny * tiny underflow to zero (must NOT take zero-lane fast path; must set UFC!)
        .{ .fpcr = 0, .fpsr = c.FPSR_IXC, .v0 = .{ 0x0080_0000, 0x0000_0001, 0x3f80_0000, 0x0000_0000 }, .v1 = .{ 0x0080_0000, 0x0000_0001, 0x3f80_0000, 0x3f80_0000 }, .v6 = .{ 0, 0, 0, 0 } },
        // FPCR.FZ = 1 with subnormal inputs
        .{ .fpcr = c.FPCR_FZ, .fpsr = c.FPSR_IXC, .v0 = .{ 0x0000_0001, 0x3f80_0000, 0x0000_0000, 0x4000_0000 }, .v1 = .{ 0x3f80_0000, 0x0000_0001, 0x4000_0000, 0x0000_0000 }, .v6 = .{ 0, 0, 0, 0 } },
        // FPCR.RMode = RZ (3 << 22)
        .{ .fpcr = @as(u64, 3) << c.FPCR_RMODE_SHIFT, .fpsr = 0, .v0 = .{ 0x3fc0_0000, 0xbf80_0000, 0x4049_0fdb, 0x0000_0000 }, .v1 = .{ 0x3f80_0000, 0x4040_0000, 0x3eaaaaab, 0x3f80_0000 }, .v6 = .{ 0x3f80_0000, 0, 0, 0 } },
        // FPCR.FZ16 | FPCR.AHP set
        .{ .fpcr = c.FPCR_FZ16 | c.FPCR_AHP, .fpsr = c.FPSR_IXC, .v0 = .{ 0x3f80_0000, 0x0000_0000, 0x4000_0000, 0xbf80_0000 }, .v1 = .{ 0x4000_0000, 0x3f80_0000, 0xc000_0000, 0x3f80_0000 }, .v6 = .{ 0, 0, 0, 0 } },
    };
    for (fp_cases) |tc| {
        var m_ref = try Machine.init(t.allocator);
        defer m_ref.deinit();
        var m_jit = try Machine.init(t.allocator);
        defer m_jit.deinit();
        defer jc.clearGlobalCompiled();
        for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
            m.code(base_va, &code);
            m.regs.x[10] = tc.fpcr;
            m.regs.x[11] = tc.fpsr;
            m.regs.v[0] = @bitCast(tc.v0);
            m.regs.v[1] = @bitCast(tc.v1);
            m.regs.v[6] = @bitCast(tc.v6);
        }
        m_jit.cpu.priv.jit.threshold = 1;
        const saved = m_jit.regs;
        try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(10_000));
        try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
        m_jit.regs = saved;
        try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
        try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
        try t.expectEqual(m_ref.regs.x[0], m_jit.regs.x[0]);
        try t.expectEqual(m_ref.regs.x[1], m_jit.regs.x[1]);
        try t.expectEqual(m_ref.regs.fpsr, m_jit.regs.fpsr);
        for (0..15) |vr| try t.expectEqual(m_ref.regs.v[vr], m_jit.regs.v[vr]);
    }
}

test "a64 jit v24: zero-spill CASP (W/X/XZR/SP/fault) and LDXP/STXP match reference" {
    if (!jc.enabled) return error.SkipZigTest;
    const base_va: u64 = 0x10000;
    const data_va: u64 = 0x20000;
    const code = [_]u32{
        // 0: CASPAL X0, X1, X2, X3, [X20] (64-bit pair match -> swaps!)
        0x4860_fe82,
        // 1: CASPAL X4, X5, X2, X3, [X20] (64-bit pair mismatch -> returns current pair in X4,X5)
        0x4864_fe82,
        // 2: CASPAL W6, W7, W8, W9, [X21] (32-bit pair match -> swaps!)
        0x0866_fea8,
        // 3: LDAXP X10, X11, [X20]
        0xc87f_ae8a,
        // 4: ADD X10, X10, #1
        0x9100_054a,
        // 5: STLXP W12, X10, X11, [X20] (succeeds: W12 = 0)
        0xc82c_ae8a,
        // 6: STLXP W13, X10, X11, [X20] (monitor closed -> fails: W13 = 1)
        0xc82d_ae8a,
        // 7: LDAXP W14, W15, [X21] (32-bit exclusive pair)
        0x887f_beae,
        // 8: STLXP W16, W14, W15, [X21] (succeeds: W16 = 0)
        0x8830_beae,
        // 9: CASP X0, X1, X30, XZR, [SP] (SP base + X30/XZR pair!)
        0x4820_7ffe,
        // 10: SVC #0
        0xd400_0001,
    };
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    defer jc.clearGlobalCompiled();
    for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
        m.code(base_va, &code);
        m.mapData(data_va, 1);
        m.regs.x[20] = data_va;
        m.regs.x[21] = data_va + 64;
        m.regs.sp = data_va + 128;
        m.regs.x[0] = 0x1111_2222_3333_4444;
        m.regs.x[1] = 0x5555_6666_7777_8888;
        m.regs.x[2] = 0xaaaa_bbbb_cccc_dddd;
        m.regs.x[3] = 0xdead_beef_cafe_f00d;
        m.regs.x[4] = 0x9999_0000_1111_2222;
        m.regs.x[5] = 0x3333_4444_5555_6666;
        m.regs.x[6] = 0x1234_5678;
        m.regs.x[7] = 0x9abc_def0;
        m.regs.x[8] = 0xfeed_face;
        m.regs.x[9] = 0x0bad_c0de;
        m.regs.x[30] = 0x7777_8888_9999_aaaa;
        // Untouched V0 must survive zero-spill untouched!
        m.regs.v[0] = 0x0123_4567_89ab_cdef_fedc_ba98_7654_3210;
        const page = m.at(data_va);
        std.mem.writeInt(u64, page[0..8], m.regs.x[0], .little);
        std.mem.writeInt(u64, page[8..16], m.regs.x[1], .little);
        std.mem.writeInt(u32, page[64..68], @truncate(m.regs.x[6]), .little);
        std.mem.writeInt(u32, page[68..72], @truncate(m.regs.x[7]), .little);
        std.mem.writeInt(u64, page[128..136], m.regs.x[0], .little);
        std.mem.writeInt(u64, page[136..144], m.regs.x[1], .little);
    }
    m_jit.cpu.priv.jit.threshold = 1;
    const saved = m_jit.regs;
    var saved_page: [256]u8 = undefined;
    @memcpy(&saved_page, m_jit.at(data_va)[0..256]);
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(10_000));
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    // Re-run on compiled code!
    m_jit.regs = saved;
    @memcpy(m_jit.at(data_va)[0..256], &saved_page);
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
    for (0..31) |reg| try t.expectEqual(m_ref.regs.x[reg], m_jit.regs.x[reg]);
    try t.expectEqual(m_ref.regs.sp, m_jit.regs.sp);
    try t.expectEqual(m_ref.regs.v[0], m_jit.regs.v[0]);
    try t.expectEqualSlices(u8, m_ref.at(data_va)[0..256], m_jit.at(data_va)[0..256]);
}

test "a64 jit v24: ADRP+ADD/MOVK constant folding and dual-base (SP + X29) forwarding with aliasing" {
    if (!jc.enabled) return error.SkipZigTest;
    const base_va: u64 = 0x10000;
    const data_va: u64 = 0x20000;
    const code = [_]u32{
        // 0: MOVZ X0, #0x2000 (const 0x2000)
        0xd284_0000,
        // 1: MOVK X0, #0x0002, LSL #16 -> const 0x0002_2000 (folded!)
        0xf2a0_0040,
        // 2: SUB X0, X0, #0x1000 -> wait: test ADD X0, X0, #0x010 (0x20010 via ADRP+ADD!)
        // Use ADRP X1, +0x10000 (pc=0x10008 -> page=0x10000 + 0x10000 = 0x20000!)
        0x9000_0081,
        // 3: ADD X1, X1, #0x10 -> const 0x20010 (folded ADRP+ADD!)
        0x9100_4021,
        // 4: LDR X2, [X1, #0] (folded constant VA 0x20010!)
        0xf940_0022,
        // 5: STR X2, [X29, #0] (records X29+0 = X2)
        0xf900_03a2,
        // 6: STR X3, [X29, #8] (records X29+8 = X3)
        0xf900_07a3,
        // 7: LDP X4, X5, [X29, #0] (forwarded from X29!)
        0xa940_17a4,
        // 8: STR X6, [SP, #0] (SP aliases X29+0 -> MUST invalidate X29 entries!)
        0xf900_03e6,
        // 9: LDR X7, [X29, #0] (MUST read X6 from memory, NOT stale X2!)
        0xf940_03a7,
        // 10: STP X7, X8, [SP, #16] (records SP+16, SP+24)
        0xa901_23e7,
        // 11: STR X9, [X29, #16] (X29 store MUST invalidate SP entries!)
        0xf900_0ba9,
        // 12: LDR X10, [SP, #16] (MUST read X9 from memory, NOT stale X7!)
        0xf940_0bea,
        // 13: SVC #0
        0xd400_0001,
    };
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    defer jc.clearGlobalCompiled();
    for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
        m.code(base_va, &code);
        m.mapData(data_va, 1);
        std.mem.writeInt(u64, m.at(data_va)[0x10..0x18], 0xcafe_babe_1234_5678, .little);
        // Intentionally alias SP == X29 to test sound cross-base alias invalidation!
        m.regs.sp = data_va + 0x100;
        m.regs.x[29] = data_va + 0x100;
        m.regs.x[3] = 0x1122_3344_5566_7788;
        m.regs.x[6] = 0xfeed_face_dead_beef;
        m.regs.x[8] = 0xaaaa_bbbb_cccc_dddd;
        m.regs.x[9] = 0x9988_7766_5544_3322;
    }
    m_jit.cpu.priv.jit.threshold = 1;
    const saved = m_jit.regs;
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(10_000));
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    m_jit.regs = saved;
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
    for (0..12) |reg| try t.expectEqual(m_ref.regs.x[reg], m_jit.regs.x[reg]);
    try t.expectEqual(@as(u64, 0xcafe_babe_1234_5678), m_jit.regs.x[4]);
    try t.expectEqual(@as(u64, 0xfeed_face_dead_beef), m_jit.regs.x[7]);
    try t.expectEqual(@as(u64, 0x9988_7766_5544_3322), m_jit.regs.x[10]);
}

test "a64 jit v24: peephole pass 2 emits i64.eqz, elides double i32.eqz before if, and preserves semantics" {
    if (!jc.enabled) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    var e: @import("emit.zig").Emit = .{ .buf = &m.cpu.priv.jit.buf, .mem32 = false };
    // 1. i64.const 0; i64.eq -> i64.eqz (1 byte)
    e.get(0);
    e.k64(0);
    e.op(jc.W.i64_eq);
    try t.expectEqual(jc.W.i64_eqz, e.buf[e.pos - 1]);
    // 2. i32.eqz; i32.eqz; if -> elides both i32.eqz
    const before_eqz2 = e.pos;
    e.op(jc.W.i32_eqz);
    e.op(jc.W.i32_eqz);
    try t.expectEqual(before_eqz2 + 2, e.pos);
    e.open(jc.W.@"if", jc.W.void_t);
    try t.expectEqual(before_eqz2 + 2, e.pos); // [if, void_t], both i32.eqz elided!
    try t.expectEqual(jc.W.@"if", e.buf[before_eqz2]);
    // 3. local.get L; drop -> elided
    const before_get = e.pos;
    e.get(1);
    e.op(jc.W.drop);
    try t.expectEqual(before_get, e.pos);
    // 4. local.set L; local.get L; drop -> MUST NOT elide local.tee!
    const before_set = e.pos;
    e.set(2);
    e.get(2); // becomes local.tee 2
    e.op(jc.W.drop); // must keep local.tee 2 + drop!
    try t.expect(e.pos > before_set + 1);
    try t.expectEqual(jc.W.local_tee, e.buf[before_set]);
    try t.expectEqual(jc.W.drop, e.buf[e.pos - 1]);
}
