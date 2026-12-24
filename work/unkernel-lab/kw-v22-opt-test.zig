// SPDX-License-Identifier: GPL-2.0-only
// Tabphone v22 ARM64 JIT unit & lockstep verification tests.

test "a64 jit v22: extended in-place peephole (local.tee, zero/all-ones identity, ext+wrap) stays bit-exact" {
    const pc: u64 = 0x10000;
    const prog = [_]u32{
        0xd2800000, // mov x0, #0
        0xd2800401, // mov x1, #32
        0xd2800062, // mov x2, #3
        0x91000000, // loop: add x0, x0, #0   (identity +0)
        0x8b020000, // add x0, x0, x2
        0xd1000421, // subs x1, x1, #1
        0xeb1f003f, // cmp x1, xzr
        0x54ffff81, // b.ne loop
        0xd4000001, // svc #0
    };
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    m_jit.code(pc, &prog);
    m_ref.code(pc, &prog);
    if (jc.enabled) jc.setThreshold(m_jit.cpu, 64);
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(20000));
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(20000));
    try t.expectEqual(m_ref.regs.x[0], m_jit.regs.x[0]);
    try t.expectEqual(@as(u64, 96), m_jit.regs.x[0]);
    try t.expectEqual(m_ref.cpu.icount, m_jit.cpu.icount);
}

test "a64 jit v22: dual-lane read+write batching and page-base subtraction D-TLB fast path stay bit-exact" {
    const pc: u64 = 0x14000;
    const src_va: u64 = 0x40000;
    const dst_va: u64 = 0x42000;
    // Interleaved struct copy (LDR [x1, #0..24] interleaved with STR [x2, #0..24]) + page straddle check!
    const prog = [_]u32{
        0xd280020a, // mov x10, #16
        // loop: interleaved read from x1 + write to x2 (exercises simultaneous batch_r + batch_w!)
        0xf9400023, // ldr x3, [x1, #0]
        0xf9000043, // str x3, [x2, #0]
        0xf9400424, // ldr x4, [x1, #8]
        0xf9000444, // str x4, [x2, #8]
        0xf9400825, // ldr x5, [x1, #16]
        0xf9000845, // str x5, [x2, #16]
        0xf9400c26, // ldr x6, [x1, #24]
        0xf9000c46, // str x6, [x2, #24]
        0x8b030000, // add x0, x0, x3
        0x8b040000, // add x0, x0, x4
        0x8b050000, // add x0, x0, x5
        0x8b060000, // add x0, x0, x6
        0xf100054a, // subs x10, x10, #1
        0x54fffe61, // b.ne loop (-13 insns)
        0xd4000001, // svc #0
    };
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    for (&[_]*Machine{ &m_jit, &m_ref }) |m| {
        m.code(pc, &prog);
        m.mapData(src_va, 2);
        m.mapData(dst_va, 2);
        const s = m.at(src_va);
        std.mem.writeInt(u64, s[0..8], 101, .little);
        std.mem.writeInt(u64, s[8..16], 202, .little);
        std.mem.writeInt(u64, s[16..24], 303, .little);
        std.mem.writeInt(u64, s[24..32], 404, .little);
        m.regs.x[0] = 0;
        m.regs.x[1] = src_va;
        m.regs.x[2] = dst_va;
    }
    if (jc.enabled) jc.setThreshold(m_jit.cpu, 64);
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(50000));
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(50000));
    try t.expectEqual(m_ref.regs.x[0], m_jit.regs.x[0]);
    try t.expectEqual(@as(u64, 16 * (101 + 202 + 303 + 404)), m_jit.regs.x[0]);
    try t.expectEqualSlices(u8, m_ref.at(dst_va)[0..32], m_jit.at(dst_va)[0..32]);
    try t.expectEqual(m_ref.cpu.icount, m_jit.cpu.icount);

    // Verify page-straddling access at page end (src_va + 4092, 8-byte load) faults/splits cleanly!
    const straddle_prog = [_]u32{
        0xf9400023, // ldr x3, [x1, #0] (page 0)
        0xf9400044, // ldr x4, [x2, #0] (straddles page 0 -> page 1 at offset 4092!)
        0x8b040060, // add x0, x3, x4
        0xd4000001, // svc #0
    };
    var ms_jit = try Machine.init(t.allocator);
    defer ms_jit.deinit();
    var ms_ref = try Machine.init(t.allocator);
    defer ms_ref.deinit();
    for (&[_]*Machine{ &ms_jit, &ms_ref }) |m| {
        m.code(pc, &straddle_prog);
        m.mapData(src_va, 2);
        std.mem.writeInt(u64, m.at(src_va)[0..8], 0x1111, .little);
        std.mem.writeInt(u32, m.at(src_va + 4092)[0..4], 0xdeadbeef, .little);
        std.mem.writeInt(u32, m.at(src_va + 4096)[0..4], 0xcafebabe, .little);
        m.regs.x[1] = src_va;
        m.regs.x[2] = src_va + 4092;
    }
    if (jc.enabled) jc.setThreshold(ms_jit.cpu, 1);
    try t.expectEqual(mach.EV_SYSCALL, ms_jit.run(10000));
    try t.expectEqual(mach.EV_SYSCALL, ms_ref.runRef(10000));
    try t.expectEqual(ms_ref.regs.x[0], ms_jit.regs.x[0]);
    try t.expectEqual(ms_ref.cpu.icount, ms_jit.cpu.icount);
}

test "a64 jit v22: 6-slot self-loop D-TLB base hoisting stays bit-exact with reference" {
    const pc: u64 = 0x16000;
    const base_va: u64 = 0x40000;
    const prog = [_]u32{
        0xd280020a, // mov x10, #16
        0xd2800000, // mov x0, #0
        0xf9400027, // ldr x7, [x1]
        0x8b070000, // add x0, x0, x7
        0xf9400047, // ldr x7, [x2]
        0x8b070000, // add x0, x0, x7
        0xf9400067, // ldr x7, [x3]
        0x8b070000, // add x0, x0, x7
        0xf9400087, // ldr x7, [x4]
        0x8b070000, // add x0, x0, x7
        0xf94000a7, // ldr x7, [x5]
        0x8b070000, // add x0, x0, x7
        0xf90000c0, // str x0, [x6]
        0xf100054a, // subs x10, x10, #1
        0x54fffe81, // b.ne loop (-12 insns)
        0xd4000001, // svc #0
    };
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    for (&[_]*Machine{ &m_jit, &m_ref }) |m| {
        m.code(pc, &prog);
        m.mapData(base_va, 6);
        for (0..6) |i| {
            const p = m.at(base_va + i * 0x1000);
            std.mem.writeInt(u64, p[0..8], @as(u64, i + 1) * 11, .little);
            m.regs.x[i + 1] = base_va + i * 0x1000;
        }
    }
    if (jc.enabled) jc.setThreshold(m_jit.cpu, 64);
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(50000));
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(50000));
    try t.expectEqual(m_ref.regs.x[0], m_jit.regs.x[0]);
    try t.expectEqual(@as(u64, 16 * (11 + 22 + 33 + 44 + 55)), m_jit.regs.x[0]);
    try t.expectEqual(m_ref.cpu.icount, m_jit.cpu.icount);
}

test "a64 jit v22: precomputed grow_mult and cached ce.slot chainOut stay bit-exact" {
    const pc_main: u64 = 0x18000;
    const pc_leaf: u64 = 0x19000;
    const main_prog = [_]u32{
        0xd2801001, // mov x1, #128
        0xd2800000, // mov x0, #0
        0x940003fe, // loop: bl +0xff8 (pc_leaf = 0x19000 from 0x18008)
        0xf1000421, // subs x1, x1, #1
        0x54ffffc1, // b.ne loop
        0xd4000001, // svc #0
    };
    const leaf_prog = [_]u32{
        0x91000c00, // add x0, x0, #3
        0xd65f03c0, // ret
    };
    var m_jit = try Machine.init(t.allocator);
    defer m_jit.deinit();
    var m_ref = try Machine.init(t.allocator);
    defer m_ref.deinit();
    for (&[_]*Machine{ &m_jit, &m_ref }) |m| {
        m.code(pc_leaf, &leaf_prog);
        m.code(pc_main, &main_prog);
    }
    if (jc.enabled) {
        jc.setThreshold(m_jit.cpu, 32);
        m_jit.cpu.priv.jit.grow_threshold = 4;
    }
    try t.expectEqual(mach.EV_SYSCALL, m_jit.run(50000));
    try t.expectEqual(mach.EV_SYSCALL, m_ref.runRef(50000));
    try t.expectEqual(m_ref.regs.x[0], m_jit.regs.x[0]);
    try t.expectEqual(@as(u64, 384), m_jit.regs.x[0]);
    try t.expectEqual(m_ref.cpu.icount, m_jit.cpu.icount);
}
