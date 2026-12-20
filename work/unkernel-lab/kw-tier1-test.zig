// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 jit: tier1 emits identical position-independent single-block WASM on two CPUs" {
    if (!jc.enabled) return error.SkipZigTest;
    const emit_mod = @import("emit.zig");
    const a: u64 = 0x10000;
    const b_pc: u64 = 0x10010;
    const code = [_]u32{
        0x9100_0400, // add x0, x0, #1
        b(a + 4, b_pc),
        0xd503_201f,
        0xd503_201f,
        0x9100_0800, // add x0, x0, #2
        svc,
    };
    var saved_len: usize = 0;
    var saved_op: u32 = 0;
    var saved_chain = false;
    var saved_buf: [jc.buf_size]u8 = undefined;
    {
        var m1 = try Machine.init(t.allocator);
        defer m1.deinit();
        m1.code(a, &code);
        m1.regs.x[0] = 0;
        m1.regs.pc = a;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m1.run(100));
        try t.expectEqual(@as(u64, 3), m1.regs.x[0]);
        saved_chain = m1.cpu.priv.jit.chain;
        if (saved_chain) {
            const blk1 = try m1.cpu.lookupIn(tier.Blocks, a);
            saved_op = blk1.op;
            var lim1: usize = blk1.n;
            saved_len = try emit_mod.C.emitModule(m1.cpu, blk1, null, &lim1);
            @memcpy(saved_buf[0..saved_len], m1.cpu.priv.jit.buf[0..saved_len]);
        }
    }
    {
        var m2 = try Machine.init(t.allocator);
        defer m2.deinit();
        // Offset m2's nursery/block placement so rg.idx / b.op differ from m1.
        m2.code(0x20000, &.{ movz_x0_1, svc });
        m2.regs.pc = 0x20000;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m2.run(10));
        m2.code(a, &code);
        m2.regs.x[0] = 0;
        m2.regs.pc = a;
        try t.expectEqual(@as(u32, mach.EV_SYSCALL), m2.run(100));
        try t.expectEqual(@as(u64, 3), m2.regs.x[0]);
        if (saved_chain) {
            const blk2 = try m2.cpu.lookupIn(tier.Blocks, a);
            try t.expect(blk2.op != saved_op);
            var lim2: usize = blk2.n;
            const len2 = try emit_mod.C.emitModule(m2.cpu, blk2, null, &lim2);
            try t.expectEqual(saved_len, len2);
            try t.expectEqualSlices(u8, saved_buf[0..saved_len], m2.cpu.priv.jit.buf[0..len2]);
        }
    }
}
