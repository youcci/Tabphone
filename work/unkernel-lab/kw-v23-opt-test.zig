// SPDX-License-Identifier: GPL-2.0-only
// Tabphone v23 zero-bloat Wasm codegen & canonical cross-CPU region folding tests.

test "a64 jit v23: deferred CMP l_fr, i32 materialise, and zero-shift 32-bit TST match reference" {
    if (!jc.enabled) return error.SkipZigTest;
    const base_va: u64 = 0x10000;
    const code = [_]u32{
        // 0: CMP X0, X1 (non-last, consumed by CSEL + MI + VS + MRS NZCV)
        0xeb01_001f,
        // 1: CSEL X2, X3, X4, LT
        0x9a84_b062,
        // 2: CSEL X5, X3, X4, MI (reads deferred l_fr)
        0x9a84_4065,
        // 3: CSEL X6, X3, X4, VS (reads deferred l_fr via overflow)
        0x9a84_6066,
        // 4: MRS X7, NZCV (forces i32 materialise on deferred l_fr)
        0xd53b_4207,
        // 5: TST W0, #0x55 (32-bit mask < 0x8000_0000 -> zero-shift fast path)
        0x7200_1c1f,
        // 6: CSEL X8, X3, X4, EQ
        0x9a84_0068,
        // 7: MRS X9, NZCV (N=0, Z exact, C=V=0)
        0xd53b_4209,
        // 8: TST W1, #0x8000_0000 (bit 31 set -> N=1 when bit 31 of W1 is 1)
        0x7201_003f,
        // 9: MRS X10, NZCV
        0xd53b_420a,
        // 10: CMP X0, #0x7ff (immediate CMP with deferred l_fr)
        0xf11f_fc1f,
        // 11: CSEL X11, X3, X4, HI
        0x9a84_806b,
        // 12: CSEL X12, X3, X4, PL (reads deferred l_fr with bk != null)
        0x9a84_506c,
        // 13: MRS X13, NZCV
        0xd53b_420d,
        // 14: AND W14, W0, #0xff (zero-mask fast path)
        0x1200_1c0e,
        // 15: CMP W0, W1 (32-bit CMP, last in block, materialised via i32 path)
        0x6b01_001f,
        // 16: SVC #0
        0xd400_0001,
    };
    const cases = [_][2]u64{
        .{ 0, 0 },
        .{ 0, 1 },
        .{ 1, 0 },
        .{ 0x7fff_ffff, 0x8000_0000 },
        .{ 0x8000_0000, 0x7fff_ffff },
        .{ 0x8000_0000_0000_0000, 1 },
        .{ 0x7fff_ffff_ffff_ffff, 0x8000_0000_0000_0000 },
        .{ 0xffff_ffff_ffff_ffff, 0xffff_ffff_ffff_ffff },
        .{ 0x1234_5678_0000_0055, 0x8000_0000 },
        .{ 0x0000_0000_0000_07ff, 0x0000_0000_0000_07fe },
    };
    for (cases) |pair| {
        var m_ref = try Machine.init(t.allocator);
        defer m_ref.deinit();
        var m_jit = try Machine.init(t.allocator);
        defer m_jit.deinit();
        for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
            m.code(base_va, &code);
            m.regs.x[0] = pair[0];
            m.regs.x[1] = pair[1];
            m.regs.x[3] = 0xaaaa_bbbb_cccc_dddd;
            m.regs.x[4] = 0x1111_2222_3333_4444;
        }
        m_jit.cpu.priv.jit.threshold = 1;
        const saved = m_jit.regs;
        try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(10_000));
        try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
        m_jit.regs = saved;
        try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
        try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
        for (0..15) |reg| try t.expectEqual(m_ref.regs.x[reg], m_jit.regs.x[reg]);
        try t.expectEqual(m_ref.regs.nzcv, m_jit.regs.nzcv);
    }
}

test "a64 jit v23: straight-line SP store-to-load forwarding, aliasing, clobber, and zero-keepHost LDP/STP" {
    if (!jc.enabled) return error.SkipZigTest;
    const base_va: u64 = 0x12000;
    const stack_va: u64 = 0x40000;
    const code = [_]u32{
        // 0: STP X0, X1, [SP, #0]
        0xa900_07e0,
        // 1: LDR X2, [SP, #0]        -> forwarded from X0
        0xf940_03e2,
        // 2: LDR X3, [SP, #8]        -> forwarded from X1
        0xf940_07e3,
        // 3: LDP X4, X5, [SP, #0]    -> forwarded pair (X0, X1)
        0xa940_17e4,
        // 4: STR W0, [SP, #16]
        0xb900_13e0,
        // 5: LDR W6, [SP, #16]       -> forwarded zero-extended low 32 bits of X0
        0xb940_13e6,
        // 6: ADD X0, X0, #1          -> clobbers X0 (invalidates X0 entries)
        0x9100_0400,
        // 7: LDR X7, [SP, #0]        -> reloads old X0 from memory
        0xf940_03e7,
        // 8: STR X8, [SP, #24]
        0xf900_0fe8,
        // 9: STR X9, [X10, #0]       -> non-SP store aliasing SP+24; clears sp_fwd
        0xf900_0149,
        // 10: LDR X11, [SP, #24]     -> reads X9 from memory
        0xf940_0feb,
        // 11: STP X12, X13, [SP, #32]
        0xa902_37ec,
        // 12: STRB W14, [SP, #34]    -> overlapping byte store into [SP+32..40)
        0x3900_8bee,
        // 13: LDR X15, [SP, #32]     -> reloads modified bytes from memory
        0xf940_13ef,
        // 14: LDR X16, [SP, #40]     -> untouched slot [SP+40..48), forwarded from X13
        0xf940_17f0,
        // 15: STP XZR, X1, [SP, #48]
        0xa903_07ff,
        // 16: LDP X17, X18, [SP, #48] -> forwarded (0, X1)
        0xa943_4bf1,
        // 17: SVC #0
        0xd400_0001,
    };

    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
        m.code(base_va, &code);
        m.mapData(stack_va, 1);
        m.regs.sp = stack_va + 0x200;
        m.regs.x[0] = 0xdead_beef_cafe_babe;
        m.regs.x[1] = 0x1122_3344_5566_7788;
        m.regs.x[8] = 0x8888_8888_8888_8888;
        m.regs.x[9] = 0x9999_9999_9999_9999;
        m.regs.x[10] = stack_va + 0x200 + 24;
        m.regs.x[12] = 0x0123_4567_89ab_cdef;
        m.regs.x[13] = 0xfedc_ba98_7654_3210;
        m.regs.x[14] = 0xaa;
    }
    m_jit.cpu.priv.jit.threshold = 1;
    const saved = m_jit.regs;
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(10_000));
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    m_jit.regs = saved;
    @memset(m_jit.at(stack_va), 0);
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(10_000));
    try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
    for (0..20) |reg| try t.expectEqual(m_ref.regs.x[reg], m_jit.regs.x[reg]);
}

test "a64 jit v23: direct conditional region branch (cbz/tbz) and cross-CPU global_compiled_pcs" {
    if (!jc.enabled) return error.SkipZigTest;
    jc.clearGlobalCompiled();
    defer jc.clearGlobalCompiled();
    const base_va: u64 = 0x20000;
    const code = [_]u32{
        0xb400_00e0, // cbz x0, +28 (0x2001c)
        0xd100_0400, // sub x0, x0, #1
        0x3600_0060, // tbz w0, #0, +12 (0x20014)
        0x9100_0c21, // add x1, x1, #3
        0x17ff_fffc, // b -16 (0x20000)
        0x9100_1421, // add x1, x1, #5
        0x17ff_fffa, // b -24 (0x20000)
        0xd400_0001, // svc #0
    };
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    for (&[_]*Machine{ &m_ref, &m_jit }) |m| {
        m.code(base_va, &code);
        m.regs.x[0] = 200;
        m.regs.x[1] = 0;
    }
    const saved = m_jit.regs;
    jc.setThreshold(m_jit.cpu, 16384);
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(100_000));
    m_jit.regs.x[0] = 4000;
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(200_000));
    try t.expect(m_jit.cpu.priv.jit.compiles >= 1);
    try t.expect(jc.isGlobalCompiled(base_va));
    m_jit.regs = saved;
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(100_000));
    try t.expectEqual(m_ref.regs.x[0], m_jit.regs.x[0]);
    try t.expectEqual(m_ref.regs.x[1], m_jit.regs.x[1]);
}
