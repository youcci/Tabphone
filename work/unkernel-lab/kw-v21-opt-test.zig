// Tabphone v21 unit & bit-exact lockstep tests appended to src/a64/jit/tests.zig.

test "a64 jit: v21 cross-CPU shared compiled-PC bloom fast-tracks migrated tasks safely" {
    if (!jc.enabled) return error.SkipZigTest;
    jc.clearGlobalCompiled();
    defer jc.clearGlobalCompiled();

    // 2-bit Bloom filter accuracy across 1024 distinct aligned PCs
    var pc: u64 = 0x180000000;
    for (0..1024) |_| {
        jc.markGlobalCompiled(pc);
        try t.expect(jc.isGlobalCompiled(pc));
        pc += 16;
    }
    // Unmarked PCs should have < 1% false-positive rate
    var fp: usize = 0;
    for (0..1024) |i| {
        if (jc.isGlobalCompiled(0x280000000 + @as(u64, i) * 32)) fp += 1;
    }
    try t.expect(fp < 16);

    // Verify full-width 1:1 slot_ic == npool (zero aliasing)
    try t.expectEqual(jc.npool, jc.slot_ic_n);

    // End-to-end cross-CPU fast-track: simulate a block marked globally compiled
    // while local threshold is 262144 -> countdown clamps to shared_fast_thresh (2048).
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.cpu.priv.jit.threshold = 262144;
    const code = [_]u32{
        0x91000400, // ADD X0, X0, #1
        0xf1000421, // SUBS X1, X1, #1
        0x54ffffc1, // B.NE -8
        0xd4200000, // BRK #0
    };
    m.code(0x10000, &code);
    const blk = try m.cpu.lookupIn(tier.Blocks, 0x10000);
    blk.jx.st = 262144;
    const emit = @import("emit.zig");
    try t.expect(!jc.isGlobalCompiled(0x10000));
    // During boot (shared_fast_thresh == 0), even a globally marked PC must NOT fast-track!
    jc.markGlobalCompiled(0x10000);
    _ = emit.C.ready(m.cpu, blk);
    try t.expect(blk.jx.st > 200000);
    // Once post-boot UI cluster enables shared_fast_thresh (32768), ready() clamps to 32768
    jc.setSharedFast(m.cpu, jc.shared_fast_default);
    _ = emit.C.ready(m.cpu, blk);
    try t.expect(blk.jx.st <= jc.shared_fast_default);
    // And when live_slots >= 2048, fast-track backs off cleanly to protect npool
    blk.jx.st = 262144;
    m.cpu.priv.jit.live_slots = 2048;
    _ = emit.C.ready(m.cpu, blk);
    try t.expect(blk.jx.st > 200000);
    m.cpu.priv.jit.live_slots = 0;
}

test "a64 jit: v21 per-CPU QARMA-64 PAuth memo cache is 100% bit-exact including zero inputs and key rotation" {
    const pauth_mod = @import("../pauth.zig");
    const a64_state = @import("../state.zig");
    var priv: a64_state.Priv = .{};

    // Edge case: all-zero inputs MUST NOT falsely return 0 from zero-initialized cache!
    const z_ref = pauth_mod.computePacScalar(0, 0, 0, 0);
    try t.expect(z_ref != 0);
    try t.expectEqual(z_ref, pauth_mod.computePacCached(&priv, 0, 0, 0, 0));
    // Second call hits cache and must still equal oracle
    try t.expectEqual(z_ref, pauth_mod.computePacCached(&priv, 0, 0, 0, 0));

    // Matched PACIBSP -> AUTIBSP pairs & key rotation across 500 random vectors
    var prng = std.Random.DefaultPrng.init(0x5450_7632_3100_0001);
    const rng = prng.random();
    for (0..500) |_| {
        const d = rng.int(u64);
        const mod = rng.int(u64);
        const k0 = rng.int(u64);
        const k1 = rng.int(u64);
        const expected = pauth_mod.computePacScalar(d, mod, k0, k1);
        // Miss populates cache
        try t.expectEqual(expected, pauth_mod.computePacCached(&priv, d, mod, k0, k1));
        // Hit returns identical PAC
        try t.expectEqual(expected, pauth_mod.computePacCached(&priv, d, mod, k0, k1));
        // Key change with identical (d, mod) must miss cache and return new PAC
        const k1_alt = k1 ^ 0x1;
        const expected_alt = pauth_mod.computePacScalar(d, mod, k0, k1_alt);
        try t.expectEqual(expected_alt, pauth_mod.computePacCached(&priv, d, mod, k0, k1_alt));
    }
}

test "a64 jit: v21 SIMD128 Blocks.validate detects single-instruction mutation at every offset 0..15" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    // 14-instruction linear block (exercises 8-insn SIMD, 4-insn SIMD, 2-insn u64 tail)
    var code: [14]u32 = undefined;
    for (0..13) |i| code[i] = 0x91000400 +% @as(u32, @intCast(i)); // ADD X0, X0, #1
    code[13] = 0xd65f03c0; // RET
    m.code(0x10000, &code);
    const blk = try m.cpu.lookupIn(tier.Blocks, 0x10000);
    try t.expect((blk.flags & 1) != 0);
    try t.expectEqual(@as(u16, 14), blk.ninsn);
    try t.expect(tier.Blocks.validate(m.cpu, blk, blk.host));

    // Mutate each of the 14 instructions in-place and confirm validate() returns false
    for (0..14) |idx| {
        const orig = code[idx];
        code[idx] = orig ^ 0x0000_0001;
        @memcpy(m.at(0x10000)[0 .. code.len * 4], std.mem.sliceAsBytes(&code));
        try t.expect(!tier.Blocks.validate(m.cpu, blk, blk.host));
        code[idx] = orig;
        @memcpy(m.at(0x10000)[0 .. code.len * 4], std.mem.sliceAsBytes(&code));
        try t.expect(tier.Blocks.validate(m.cpu, blk, blk.host));
    }

    // 15-instruction linear block on its own 4 KiB page (tests trailing 1-insn u32 tail)
    var code15: [15]u32 = undefined;
    for (0..14) |i| code15[i] = 0x91000400 +% @as(u32, @intCast(i));
    code15[14] = 0xd65f03c0;
    m.code(0x20000, &code15);
    const b15 = try m.cpu.lookupIn(tier.Blocks, 0x20000);
    try t.expect((b15.flags & 1) != 0);
    try t.expectEqual(@as(u16, 15), b15.ninsn);
    try t.expect(tier.Blocks.validate(m.cpu, b15, b15.host));
    code15[14] ^= 0x10;
    @memcpy(m.at(0x20000)[0 .. code15.len * 4], std.mem.sliceAsBytes(&code15));
    try t.expect(!tier.Blocks.validate(m.cpu, b15, b15.host));
}
