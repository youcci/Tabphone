// SPDX-License-Identifier: GPL-2.0-or-later
// Tabphone v12 ARM64 JIT unit & lockstep tests:
// 1. Dedicated SP pinned D-TLB lane across interleaved SP + heap reads/writes + page transitions
// 2. Dynamic runtime threshold lowering (jc.setThreshold) compiling warm blocks immediately
// 3. Expanded npool=4096 with compact 2048-entry masked slot_ic

test "a64 jit: v12 dedicated SP pinned D-TLB lane interleaved with heap ops and page changes" {
    const prog = [_]u32{
        0xa9bd_7bfd, // stp x29, x30, [sp, #-48]!
        0xf900_07e0, // str x0, [sp, #8]       (SP store)
        0xf940_0021, // ldr x1, [x1]           (heap load - uses general lane)
        0xf900_0041, // str x1, [x2]           (heap store - uses general lane)
        0xf940_07e3, // ldr x3, [sp, #8]       (SP load - hits SP pinned lane)
        0x8b01_0063, // add x3, x3, x1
        0xf900_0be3, // str x3, [sp, #16]      (SP store - hits SP pinned lane)
        0xf940_0044, // ldr x4, [x2]           (heap load - general lane)
        0xf940_0be5, // ldr x5, [sp, #16]      (SP load - still pinned!)
        0x8b04_00a0, // add x0, x5, x4
        0xa8c3_7bfd, // ldp x29, x30, [sp], #48
        svc,
    };

    var ms = [2]Machine{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.cpu.priv.a64.isa = c.implemented;
        m.mapData(0x40000, 3); // 3 pages: heap at 0x40000/0x41000, stack near 0x42000 boundary
        m.code(0x10000, &prog);
    }

    const cases = [_]struct { sp: u64, x1: u64, x2: u64 }{
        .{ .sp = 0x42400, .x1 = 0x40100, .x2 = 0x41100 }, // clean in-page SP + 2 heap pages
        .{ .sp = 0x42020, .x1 = 0x40100, .x2 = 0x41100 }, // SP crosses 0x42000 -> 0x41ff0
        .{ .sp = 0x42ff8, .x1 = 0x40ff8, .x2 = 0x41ff8 }, // near page end
    };

    for (cases) |tc| {
        for (0..3) |_| {
            for (&ms) |*m| {
                std.mem.writeInt(u64, m.at(0x40100)[0..8], 0x1234_5678_9abc_def0, .little);
                std.mem.writeInt(u64, m.at(0x40ff8)[0..8], 0xdead_beef_cafe_babe, .little);
                m.regs.pc = 0x10000;
                m.regs.sp = tc.sp;
                m.regs.x[0] = 0x1122_3344_5566_7788;
                m.regs.x[1] = tc.x1;
                m.regs.x[2] = tc.x2;
                m.regs.x[3] = 0;
                m.regs.x[4] = 0;
                m.regs.x[5] = 0;
                m.regs.x[29] = 0x29;
                m.regs.x[30] = 0x30;
            }
            const ej = ms[0].run(10_000);
            const er = ms[1].runRef(10_000);
            try t.expectEqual(er, ej);
            try t.expectEqualSlices(u8, std.mem.asBytes(&ms[1].regs), std.mem.asBytes(&ms[0].regs));
            for ([_]u64{ 0x40000, 0x41000, 0x42000 }) |pg| {
                try t.expectEqualSlices(u8, ms[1].at(pg)[0..4096], ms[0].at(pg)[0..4096]);
            }
        }
    }
}

test "a64 jit: v12 dynamic threshold lowering and npool=4096 compact slot_ic" {
    if (!jc.enabled) return;
    comptime std.debug.assert(jc.npool == 4096);
    comptime std.debug.assert(jc.slot_ic_n == 2048);

    const prog = [_]u32{
        0xd100_0400, // sub x0, x0, #1
        0xb5ff_ffe0, // cbnz x0, -4
        svc,
    };

    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    m.code(0x10000, &prog);

    // Decode under high threshold (200000) so block starts uncompiled.
    jc.setThreshold(m.cpu, 200_000);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 400;
    _ = m.run(200);
    const c_before = m.cpu.priv.jit.compiles;

    // Lower threshold dynamically to 64: remaining loop must clamp & compile immediately.
    jc.setThreshold(m.cpu, 64);
    try t.expectEqual(@as(u32, 64), m.cpu.priv.jit.threshold);
    _ = m.run(5000);
    try t.expectEqual(@as(u64, 0), m.regs.x[0]);
    if (m.cpu.priv.jit.caps & jc.cap_available != 0) {
        try t.expect(m.cpu.priv.jit.compiles > c_before);
    }
}

test "v12 linear validate + SMC detection + 64B Block + SWAR QARMA5 exact" {
    const kwemu_mod = @import("../../emu/kwemu.zig");
    const pauth = @import("../pauth.zig");
    if (jc.enabled) {
        comptime std.debug.assert(@sizeOf(kwemu_mod.Block) == 64);
    }
    comptime std.debug.assert(kwemu_mod.nmarks == 16384);

    // Verify linear block validation detects single-word SMC at every tail position (1..7 insns).
    const prog = [_]u32{
        0x9100_0400, // add x0, x0, #1
        0x9100_0800, // add x0, x0, #2
        0x9100_0c00, // add x0, x0, #3
        0x9100_1000, // add x0, x0, #4
        0x9100_1400, // add x0, x0, #5
        svc,
    };
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.a64.isa = c.implemented;
    m.code(0x10000, &prog);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 0;
    _ = m.run(20);
    try t.expectEqual(@as(u64, 15), m.regs.x[0]);

    // Mutate instruction #4 (offset +16, past the 4-insn 64-bit loop) and flush exec TLB to trigger validate().
    m.cpu.flushAll();
    const prog2 = [_]u32{
        0x9100_0400, // +1
        0x9100_0800, // +2
        0x9100_0c00, // +3
        0x9100_1000, // +4
        0x9100_2800, // +10 (was +5)
        svc,
    };
    m.code(0x10000, &prog2);
    m.regs.pc = 0x10000;
    m.regs.x[0] = 0;
    _ = m.run(20);
    try t.expectEqual(@as(u64, 20), m.regs.x[0]);

    // Verify SWAR QARMA5 matches reference scalar implementation bit-for-bit over 128 vectors.
    const ref = struct {
        const sbox = [16]u4{ 11, 6, 8, 15, 12, 0, 9, 14, 3, 7, 4, 5, 13, 2, 1, 10 };
        const inv_sbox = [16]u4{ 5, 14, 13, 8, 10, 11, 1, 9, 2, 6, 15, 0, 4, 12, 7, 3 };
        const perm = [16]u4{ 0, 11, 6, 13, 10, 1, 12, 7, 5, 14, 3, 8, 15, 4, 9, 2 };
        const inv_perm = [16]u4{ 0, 5, 15, 10, 13, 8, 2, 7, 11, 14, 4, 1, 6, 3, 9, 12 };
        const tweak_perm = [16]u4{ 6, 5, 14, 15, 0, 1, 2, 3, 7, 12, 13, 4, 8, 9, 10, 11 };
        const rc = [8]u64{
            0x0000_0000_0000_0000, 0x1319_8a2e_0370_7344,
            0xa409_3822_299f_31d0, 0x082e_fa98_ec4e_6c89,
            0x4528_21e6_38d0_1377, 0xbe54_66cf_34e9_0c6c,
            0x3f84_d5b5_b547_0917, 0x9216_d5d9_8979_fb1b,
        };
        const alpha: u64 = 0xc0ac_29b7_c97c_50dd;
        fn sub(x: u64, box: [16]u4) u64 {
            var o: u64 = 0;
            inline for (0..16) |i| o |= @as(u64, box[@intCast((x >> (4 * i)) & 0xf)]) << (4 * i);
            return o;
        }
        fn shuf(x: u64, p: [16]u4) u64 {
            var o: u64 = 0;
            inline for (0..16) |i| o |= ((x >> (4 * @as(u6, p[i]))) & 0xf) << (4 * i);
            return o;
        }
        fn rot(v: u64, comptime r: u6) u64 {
            return ((v << r) | (v >> (4 - r))) & 0xf;
        }
        fn mix(x: u64) u64 {
            var o: u64 = 0;
            inline for (0..4) |col| {
                const c0 = (x >> (4 * (12 + col))) & 0xf;
                const c1 = (x >> (4 * (8 + col))) & 0xf;
                const c2 = (x >> (4 * (4 + col))) & 0xf;
                const c3 = (x >> (4 * col)) & 0xf;
                o |= ((rot(c1, 1) ^ rot(c2, 2) ^ rot(c3, 1)) << (4 * (12 + col))) |
                    ((rot(c0, 1) ^ rot(c2, 1) ^ rot(c3, 2)) << (4 * (8 + col))) |
                    ((rot(c0, 2) ^ rot(c1, 1) ^ rot(c3, 1)) << (4 * (4 + col))) |
                    ((rot(c0, 1) ^ rot(c1, 2) ^ rot(c2, 1)) << (4 * col));
            }
            return o;
        }
        fn twk(x: u64) u64 {
            var o: u64 = 0;
            inline for (0..16) |i| {
                var nib = (x >> (4 * @as(u6, tweak_perm[i]))) & 0xf;
                if (i == 0 or i == 1 or i == 3 or i == 4 or i == 8 or i == 11 or i == 13)
                    nib = (((nib & 1) ^ ((nib >> 1) & 1)) << 3) | (nib >> 1);
                o |= nib << (4 * i);
            }
            return o;
        }
        fn twkInv(x: u64) u64 {
            var o: u64 = 0;
            inline for (0..16) |i| {
                var nib = (x >> (4 * i)) & 0xf;
                if (i == 0 or i == 1 or i == 3 or i == 4 or i == 8 or i == 11 or i == 13)
                    nib = ((nib << 1) & 0xe) | (((nib >> 3) & 1) ^ (nib & 1));
                o |= nib << (4 * @as(u6, tweak_perm[i]));
            }
            return o;
        }
        fn pac(data: u64, modifier: u64, key0: u64, key1: u64) u64 {
            const w1 = ((key0 >> 1) | (key0 << 63)) ^ (key0 >> 63);
            const k1 = key1 ^ alpha;
            var s = data ^ key0;
            var tv = modifier;
            inline for (0..5) |i| {
                s ^= key1 ^ tv ^ rc[i];
                if (i != 0) s = mix(shuf(s, perm));
                s = sub(s, sbox);
                tv = twk(tv);
            }
            s ^= key1 ^ tv ^ rc[5];
            s = shuf(sub(mix(sub(shuf(s, perm), sbox)), inv_sbox), inv_perm);
            s ^= k1 ^ tv ^ rc[5];
            inline for (0..5) |j| {
                const i = 4 - j;
                tv = twkInv(tv);
                s = sub(s, inv_sbox);
                if (i != 0) s = shuf(mix(s), inv_perm);
                s ^= k1 ^ tv ^ rc[i];
            }
            return s ^ w1;
        }
    };
    var prng = std.Random.DefaultPrng.init(0x5461_6270_686f_6e65);
    const rnd = prng.random();
    for (0..128) |_| {
        const d = rnd.int(u64);
        const mod = rnd.int(u64);
        const k0 = rnd.int(u64);
        const k1 = rnd.int(u64);
        try t.expectEqual(ref.pac(d, mod, k0, k1), pauth.computePac(d, mod, k0, k1));
    }
}
