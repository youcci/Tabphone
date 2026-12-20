// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v5 JIT optimization lockstep & edge-case tests:
// - Single-page D-TLB caching (same page, alternating R/W, page cross, straddle handback,
//   generic invalidation) + coalesced STP XZR, XZR / WZR, WZR.
// - Expanded dead-flag (NZCV) elimination across inline gen, vec, and crc ops.
// - Cross-page hot leaf-callee absorption into caller regions (plain RET & RETAB).
// - Inline scalar FP16 conversions (FCVT S/D <-> H) and FP16 arithmetic (FADD/FSUB/FMUL/FDIV/FNMUL H).

fn v5Stp64(rt: u32, rt2: u32, rn: u32, imm7: i7) u32 {
    return 0xa900_0000 | (@as(u32, @as(u7, @bitCast(imm7))) << 15) | (rt2 << 10) | (rn << 5) | rt;
}
fn v5Ldp64(rt: u32, rt2: u32, rn: u32, imm7: i7) u32 {
    return 0xa940_0000 | (@as(u32, @as(u7, @bitCast(imm7))) << 15) | (rt2 << 10) | (rn << 5) | rt;
}
fn v5Stp32(rt: u32, rt2: u32, rn: u32, imm7: i7) u32 {
    return 0x2900_0000 | (@as(u32, @as(u7, @bitCast(imm7))) << 15) | (rt2 << 10) | (rn << 5) | rt;
}
fn v5Str64(rt: u32, rn: u32, imm12: u12) u32 {
    return 0xf900_0000 | (@as(u32, imm12) << 10) | (rn << 5) | rt;
}
fn v5Ldr64(rt: u32, rn: u32, imm12: u12) u32 {
    return 0xf940_0000 | (@as(u32, imm12) << 10) | (rn << 5) | rt;
}
fn v5Bl(from: u64, to: u64) u32 {
    return 0x9400_0000 | (@as(u32, @truncate((to -% from) >> 2)) & 0x3ff_ffff);
}

fn v5CheckLockstep(p0: []const u32, p1: []const u32, setup: *const fn (*Machine) void) !void {
    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        m.mapData(0x40000, 2);
        m.code(0x10000, p0);
        if (p1.len > 0) m.code(0x20000, p1);
        m.regs.pc = 0x10000;
        setup(m);
    }
    // Run 3 rounds so JIT compiles on round 1 and runs compiled (and absorbs leaves) on rounds 2-3.
    for (0..3) |_| {
        ms[0].regs.pc = 0x10000;
        ms[1].regs.pc = 0x10000;
        const e_jit = ms[0].run(5000);
        const e_ref = ms[1].runRef(5000);
        try t.expectEqual(e_ref, e_jit);
        try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
        try t.expectEqualSlices(u8, std.mem.asBytes(&ms[1].regs), std.mem.asBytes(&ms[0].regs));
    }
}

test "a64 v5 jit: D-TLB single-page cache, alternating R/W, page cross, straddle, and coalesced zero stores" {
    const code = [_]u32{
        v5Stp64(0, 1, 10, 0), // store X0, X1 at [0x40000]
        v5Stp64(31, 31, 10, 2), // coalesced STP XZR, XZR at [0x40010]
        v5Stp32(31, 31, 10, 8), // coalesced STP WZR, WZR at [0x40020]
        v5Ldp64(2, 3, 10, 0), // read hit
        v5Ldp64(4, 5, 10, 2), // read hit -> 0, 0
        v5Ldr64(6, 10, 4), // read hit -> 0
        v5Str64(2, 11, 0), // page 2 write (miss -> refreshes l_wvpn)
        v5Str64(3, 11, 1), // page 2 write (hit!)
        v5Ldr64(7, 11, 0), // page 2 read (miss -> refreshes l_rvpn)
        v5Ldr64(8, 11, 1), // page 2 read (hit!)
        v5Str64(0, 12, 0), // straddling store at 0x40ffc (hands back cleanly!)
        v5Ldr64(9, 12, 0), // straddling load at 0x40ffc (hands back cleanly!)
        svc,
    };
    try v5CheckLockstep(&code, &.{}, struct {
        fn s(m: *Machine) void {
            m.regs.x[0] = 0x1122_3344_5566_7788;
            m.regs.x[1] = 0x99aa_bbcc_ddee_ff00;
            m.regs.x[10] = 0x40000;
            m.regs.x[11] = 0x41000;
            m.regs.x[12] = 0x40ffc;
        }
    }.s);
}

test "a64 v5 jit: expanded dead-flag elimination across inline gen, vec, and crc ops" {
    const code = [_]u32{
        0xf100_0400, // SUBS X0, X0, #1 (flags dead!)
        0x9e67_0000, // FMOV D0, X0 (gen .from_x -> .none)
        0x4f00_0401, // MOVI V1.16B, #0 (gen .movi -> .none)
        0x4ea1_8402, // ADD V2.4S, V0.4S, V1.4S (vec pure -> .none)
        0x9ac1_4c03, // CRC32X W3, W0, X1 (crc -> .none)
        0xf100_0800, // SUBS X0, X0, #2 (live flags!)
        0x9a81_0004, // CSEL X4, X0, X1, EQ
        svc,
    };
    try v5CheckLockstep(&code, &.{}, struct {
        fn s(m: *Machine) void {
            m.regs.x[0] = 3;
            m.regs.x[1] = 0xdead_beef;
        }
    }.s);
}

test "a64 v5 jit: cross-page hot leaf-callee absorption (RET and RETAB)" {
    // Caller at 0x10000 calls leaf at 0x20000 (ending in RET) and leaf2 at 0x20010 (ending in RETAB).
    const caller = [_]u32{
        v5Bl(0x10000, 0x20000), // bl leaf1
        v5Bl(0x10004, 0x20010), // bl leaf2
        0x9100_0400, // add x0, x0, #1
        svc,
    };
    const leaves = [_]u32{
        // 0x20000: leaf1 (x0 += 10; ret)
        0x9100_2800, // add x0, x0, #10
        0xd65f_03c0, // ret
        0xd503_201f, // nop
        0xd503_201f, // nop
        // 0x20010: leaf2 (x0 += 20; retab)
        0x9100_5000, // add x0, x0, #20
        0xd65f_0fff, // retab
    };
    try v5CheckLockstep(&caller, &leaves, struct {
        fn s(m: *Machine) void {
            m.regs.x[0] = 5;
        }
    }.s);
}

test "a64 v5 jit: inline scalar FP16 FCVT S/D<->H and FADD/FSUB/FMUL/FDIV/FNMUL H lockstep" {
    const ops_list = [_]u32{
        0x1ee2_4001, // FCVT S1, H0
        0x1ee2_c002, // FCVT D2, H0
        0x1e23_c023, // FCVT H3, S1
        0x1e63_c044, // FCVT H4, D2
        0x1ee1_2805, // FADD H5, H0, H1
        0x1ee1_3806, // FSUB H6, H0, H1
        0x1ee1_0807, // FMUL H7, H0, H1
        0x1ee1_1808, // FDIV H8, H0, H1
        0x1ee1_8809, // FNMUL H9, H0, H1
        svc,
    };
    const cases = [_][2]u16{
        .{ 0x3c00, 0x4000 }, // 1.0, 2.0
        .{ 0xbc00, 0x3c00 }, // -1.0, 1.0 (exact cancellation -> +0.0)
        .{ 0x0000, 0x8000 }, // +0.0, -0.0
        .{ 0x0400, 0x7bff }, // min normal (2^-14), max normal (65504)
        .{ 0x3555, 0x3999 }, // rounding ties & inexact
        .{ 0x0001, 0x3c00 }, // subnormal + 1.0 (slow path)
        .{ 0x7c00, 0x3c00 }, // +Inf + 1.0 (slow path)
        .{ 0x7e01, 0x3c00 }, // qNaN + 1.0 (slow path)
    };
    for ([_]u32{ 0, c.FPSR_IXC }) |fpsr_init| {
        for ([_]u32{ 0, 1 << 22, c.FPCR_FZ16, c.FPCR_AHP }) |fpcr_init| {
            for (cases) |pair| {
                const S = struct {
                    var va: u16 = 0;
                    var vb: u16 = 0;
                    var fc: u32 = 0;
                    var fs: u32 = 0;
                    fn setup(m: *Machine) void {
                        m.regs.v[0] = va;
                        m.regs.v[1] = vb;
                        m.regs.fpcr = fc;
                        m.regs.fpsr = fs;
                    }
                };
                S.va = pair[0];
                S.vb = pair[1];
                S.fc = fpcr_init;
                S.fs = fpsr_init;
                try v5CheckLockstep(&ops_list, &.{}, &S.setup);
            }
        }
    }
}
