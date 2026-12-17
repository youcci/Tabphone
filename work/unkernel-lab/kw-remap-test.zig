// SPDX-License-Identifier: GPL-2.0-or-later
test "a64 tier: identical remap keeps the block and JIT while a changed branch destination does not" {
    if (@import("run.zig").use_ref) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const va = 0x10000;
    const other = m.frame();
    m.code(va, &.{ A.addi(0, 0, 9), A.b(64), A.addi(0, 0, 600) });
    const offset = 65 * 4;
    const tail = [_]u32{ A.addi(0, 0, 4), A.svc };
    @memcpy(m.at(va + offset)[0..8], std.mem.sliceAsBytes(&tail));
    const orig = m.paOf(va);
    @memcpy(m.bytes(other), m.bytes(orig));
    const go = struct {
        fn run(mm: *Machine) !u64 {
            mm.regs.x[0] = 0;
            mm.regs.pc = va;
            const start = mm.cpu.icount;
            try expectEv(mm, mach.EV_SYSCALL, mm.run(100));
            try t.expectEqual(start + 4, mm.cpu.icount);
            return mm.regs.x[0];
        }
    }.run;
    if (jc.enabled) m.cpu.priv.jit.threshold = 1;
    try t.expectEqual(@as(u64, 13), try go(&m));
    const b = try m.cpu.lookupIn(tier.Blocks, va);
    const old = b.*;
    const installed = if (jc.enabled) m.cpu.priv.jit.compiles else 0;
    if (jc.enabled) try t.expect(jc.slotOf(&old) != 0);
    m.map(va, other, X);
    // Poison the old physical page. A validator reading through the old
    // pointer would reject the unchanged new copy.
    std.mem.writeInt(u32, m.bytes(orig)[0..4], A.addi(0, 0, 7), .little);
    try t.expectEqual(@as(u64, 13), try go(&m));
    try t.expect(b.host != old.host and b.tgen != old.tgen);
    try t.expectEqual(old.op, b.op);
    if (jc.enabled) {
        try t.expectEqual(installed, m.cpu.priv.jit.compiles);
        try t.expectEqual(jc.slotOf(&old), jc.slotOf(b));
    }
    @memcpy(m.bytes(orig), m.bytes(other));
    std.mem.writeInt(u32, m.bytes(orig)[offset..][0..4], A.addi(0, 0, 19), .little);
    m.map(va, orig, R | X);
    try t.expectEqual(@as(u64, 28), try go(&m));
    try t.expect(old.op != b.op);
}

test "a64 tier: remapped code marks a prefilled write alias and still checks execute permissions" {
    if (@import("run.zig").use_ref) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const pa = m.frame();
    m.code(0x50000, &.{ A.strw(3, 2, 0), A.svc });
    m.code(0x10000, &.{ A.addi(0, 0, 2), A.svc });
    @memcpy(m.bytes(pa), m.bytes(m.paOf(0x10000)));
    try expectEv(&m, mach.EV_SYSCALL, m.run(30));
    const b = try m.cpu.lookupIn(tier.Blocks, 0x10000);
    const old = b.*;
    m.map(0x10000, pa, R);
    m.regs.pc = 0x10000;
    const start = m.cpu.icount;
    try expectEv(&m, mach.EV_FAULT, m.run(30));
    try t.expectEqual(start, m.cpu.icount);
    try t.expectEqual(old.host, b.host);
    m.map(0x10000, pa, R | X);
    m.map(0x20000, pa, R | W);
    m.regs.x[2] = 0x20800;
    m.regs.pc = 0x50000;
    try expectEv(&m, mach.EV_SYSCALL, m.run(30));
    m.regs.pc = 0x10000;
    try expectEv(&m, mach.EV_SYSCALL, m.run(30));
    try t.expectEqual(old.op, b.op);
    try t.expectEqual(@as(u64, 4), m.regs.x[0]);
    m.regs.x[2] = 0x20000;
    m.regs.x[3] = A.addi(0, 0, 29);
    m.regs.pc = 0x50000;
    try expectEv(&m, mach.EV_SYSCALL, m.run(30));
    m.regs.pc = 0x10000;
    try expectEv(&m, mach.EV_SYSCALL, m.run(30));
    try t.expectEqual(@as(u64, 33), m.regs.x[0]);
    m.cpu.rmapCheck();
}

test "a64 tier: remapped unchanged code retains hotness at an exact page boundary" {
    if (!jc.enabled or @import("run.zig").use_ref) return error.SkipZigTest;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const va = 0x10ffc;
    const page = m.frame();
    const other = m.frame();
    std.mem.writeInt(u32, m.bytes(page)[4092..][0..4], A.addi(0, 0, 7), .little);
    @memcpy(m.bytes(other), m.bytes(page));
    m.cpu.priv.jit.threshold = 262144;
    m.map(0x10000, page, X);
    m.regs.pc = va;
    try expectEv(&m, mach.EV_BUDGET, m.run(1));
    const b = try m.cpu.lookupIn(tier.Blocks, va);
    const before = b.*;
    m.map(0x10000, other, X);
    m.regs.pc = va;
    try expectEv(&m, mach.EV_BUDGET, m.run(1));
    try t.expectEqual(@as(u64, 14), m.regs.x[0]);
    try t.expectEqual(before.op, b.op);
    try t.expectEqual(before.jx.st - 1, b.jx.st);
}
