// SPDX-License-Identifier: GPL-2.0-or-later
// Included in tier.zig by kw-v26-baseline.py. Keep the decoded tier active
// even under the eager wasm64 JIT test host. The reference has its own MMU.
const V26 = struct {
    const t = std.testing;
    const mach = @import("machine.zig");
    const Machine = mach.Machine;
    const code = 0x10000;
    const data = 0x18000;
    const alias = 0x24000;
    const svc = mach.svc0;
    const nop = 0xd503_201f;
    const adrp8 = 0x9000_0048; // x8 = data
    const add8 = 0x9100_0288; // add x8,x20,#0
    const mov01 = 0xaa01_03e0; // mov x0,x1

    a: Machine,
    b: Machine,

    fn init() !V26 {
        var a = try Machine.initSize(t.allocator, 128 * 1024);
        errdefer a.deinit();
        var b = try Machine.initSize(t.allocator, 128 * 1024);
        for ([_]*Machine{ &a, &b }) |m| {
            if (jc.enabled) m.cpu.priv.jit.threshold = jc.never;
            m.code(code, &.{});
            m.map(alias, m.paOf(code), 6); // writable alias of executable code
            m.mapData(data, 1);
            for (m.at(data), 0..) |*v, i| v.* = @truncate(i * 83 + 41);
        }
        return .{ .a = a, .b = b };
    }

    fn deinit(p: *V26) void {
        p.a.deinit();
        p.b.deinit();
    }

    fn program(p: *V26, words: []const u32, start: u64) ![]const Op {
        for ([_]*Machine{ &p.a, &p.b }) |m| {
            @memcpy(m.at(start)[0 .. words.len * 4], std.mem.sliceAsBytes(words));
            m.cpu.flushRange(code, code + 4096);
            m.regs = .{ .pc = start, .sp = data + 256, .nzcv = 0xb000_0000, .fpcr = 0x400000, .fpsr = 0x81 };
            m.regs.x[20] = data;
            m.regs.x[30] = start + (words.len - 1) * 4;
        }
        const blk = try p.a.cpu.lookupIn(Blocks, start);
        return (p.a.cpu.opArena(Op) + p.a.cpu.opIndex(blk.op))[0..blk.ninsn];
    }

    fn check(p: *V26, budget: u64) !void {
        p.b.regs = p.a.regs;
        const got = p.a.run(budget);
        try t.expectEqual(p.b.runRef(budget), got);
        try t.expectEqualDeep(p.b.cpu.ev, p.a.cpu.ev);
        try t.expectEqual(p.b.cpu.icount, p.a.cpu.icount);
        try t.expectEqual(p.b.cpu.budget, p.a.cpu.budget);
        try t.expectEqualSlices(u8, std.mem.asBytes(&p.b.regs), std.mem.asBytes(&p.a.regs));
        try t.expectEqualSlices(u8, p.b.at(data), p.a.at(data));
        try t.expectEqualSlices(u8, p.b.at(code), p.a.at(code));
    }

    fn fault2(p: *V26, words: []const u32, base: u64) !void {
        const o = try p.program(words, code);
        try t.expect(o[0].g != 0 or o[0].f != 0);
        p.a.regs.x[20] = base;
        p.a.regs.x[0] = 0x1122_3344_5566_7788;
        p.a.regs.x[1] = 0x8877_6655_4433_2211;
        p.a.regs.x[8] = 0x1234;
        const count = p.a.cpu.icount;
        try p.check(128);
        try t.expectEqual(mach.EV_FAULT, p.a.cpu.ev.kind);
        try t.expectEqual(code + 4, p.a.regs.pc);
        try t.expectEqual(count + 1, p.a.cpu.icount);
        try t.expectEqual(127, p.a.cpu.budget);
    }
};

test "a64 tier v26: address and transfer pairs fault exactly at the second instruction" {
    const S = V26;
    var p = try S.init();
    defer p.deinit();
    try S.t.expectEqual(16, @sizeOf(Op));
    try S.t.expectEqual(24 << 20, kwemu.cpu_size);
    // ADRP to an unmapped page or ADD using a register. Rt aliases the
    // freshly written base. Loads must leave that value intact on fault.
    for ([_]u32{ 0x9000_0068, S.add8 }) |first| {
        for ([_]u32{ 0xf940_0108, 0xb940_0108, 0xb980_0108, 0xf900_0108, 0xb900_011f }) |second| {
            try p.fault2(&.{ first, second, S.svc }, 0x1c000);
            try S.t.expectEqual(0x1c000, p.a.regs.x[8]);
        }
    }
    // Warm the first page, then put the second access (or only its second
    // half) on the unmapped page. Second STP must never write partly.
    for ([_]bool{ false, true }) |load| {
        const l: u32 = if (load) 0x0040_0000 else 0;
        try p.fault2(&.{ 0xf900_0280 | l, 0xf900_0681 | l, S.svc }, S.data + 4088);
        for ([_]u64{ 4080, 4072 }) |off|
            try p.fault2(&.{ 0xa900_0680 | l, 0xa901_0e82 | l, S.svc }, S.data + off);
        try p.fault2(&.{ 0xa900_0680 | l, 0xa93f_0e82 | l, S.svc }, S.data);
    }
    // A fault on the prefix must not run a nil check or the next store.
    for ([_]u32{ 0xf940_0280, 0xb940_0280 }) |ldr| {
        const o = try p.program(&.{ ldr, 0xb400_0040, S.nop, S.svc }, S.code);
        try S.t.expect(o[0].f != 0);
        p.a.regs.x[20] = 0x50000;
        const before = p.a.cpu.icount;
        try p.check(99);
        try S.t.expectEqual(S.code, p.a.regs.pc);
        try S.t.expectEqual(before, p.a.cpu.icount);
    }
}

test "a64 tier v26: complete live NZCV, side exits, self loops and exact partial budgets" {
    const S = V26;
    var p = try S.init();
    defer p.deinit();
    var gen = std.Random.DefaultPrng.init(0x26a64);
    const r = gen.random();
    // CMP, ADDS, SUBS, shifted SUBS, ANDS, TST. Both widths, Rd==Rn or
    // XZR, all 16 conditions. MRS observes flags on both branch outcomes.
    for ([_]u32{ 0x6b01_001f, 0x3100_0400, 0x7100_0400, 0x2b01_0000, 0x6b01_0400, 0x7200_0000, 0x6a01_001f }) |form| {
        for ([_]u32{ 0, 0x8000_0000 }) |sf| {
            for (0..16) |condition| {
                const bcond = 0x5400_0040 | @as(u32, @intCast(condition));
                const o = try p.program(&.{ form | sf, bcond, 0x9100_0442, 0xd53b_4207, S.svc }, S.code);
                try S.t.expect(o[0].g & 128 != 0 and o[1].h == .bcond_x);
                p.a.regs.x[0] = switch (condition % 4) {
                    0 => 0,
                    1 => 0x8000_0000_8000_0000,
                    2 => 0x7fff_ffff_ffff_ffff,
                    else => r.int(u64),
                };
                p.a.regs.x[1] = r.int(u64);
                try p.check(64);
                try S.t.expectEqual(p.a.regs.nzcv, p.a.regs.x[7]);
            }
        }
    }
    for (0..39) |budget| {
        for ([_][2]u32{ .{ 0xf100_0400, 0x54ff_ffe1 }, .{ 0xd100_0400, 0xb5ff_ffe0 } }) |body| {
            const o = try p.program(&.{ body[0], body[1], S.svc }, S.code);
            try S.t.expect(o[0].g != 0 and o.len == 2);
            p.a.regs.x[0] = 13;
            try p.check(budget);
        }
    }
}

test "a64 tier v26: aliases, SP and ZR, W writes, address chains and branch links" {
    const S = V26;
    var p = try S.init();
    defer p.deinit();
    const pairs = [_][2]u32{
        .{ S.adrp8, 0x9100_8108 }, // adrp + add
        .{ S.adrp8, 0xb980_0108 }, // ldrsw x8,[x8]
        .{ S.adrp8, 0xf900_0108 }, // str x8,[x8]
        .{ 0x9100_83ff, 0xf900_03ff }, // add sp,sp,#32 + str xzr,[sp]
        .{ 0x1100_83ff, 0xb940_03e0 }, // add wsp,wsp,#32 + ldr w0,[sp]
        .{ 0xd100_0400, 0x3400_0040 }, // sub x0,x0,#1 + cbz w0
        .{ 0x1100_0400, 0xb500_0040 }, // add w0,w0,#1 + cbnz x0
        .{ 0xb940_0280, 0x3500_0040 }, // ldr w0 + cbnz w0
        .{ 0xf940_0280, 0xb500_0040 }, // ldr x0 + cbnz x0
        .{ S.mov01, 0x2a00_03e1 }, // mov w1,w0 sees updated x0
        .{ S.mov01, 0x9400_0002 }, // followed bl
        .{ S.mov01, 0x9400_0400 }, // bl outside page
        .{ 0xaa1e_03e0, 0xd63f_0000 }, // mov x0,x30 + blr x0
        .{ S.mov01, 0xd63f_03c0 }, // blr x30 reads the old link
        .{ S.mov01, 0xd65f_03c0 }, // mov + ret
        .{ 0x9100_43ff, 0xd65f_03c0 }, // add sp,sp,#16 + ret
        .{ 0xa940_0280, 0xa941_0280 }, // Rt==Rt2, destinations overlap
        .{ 0xa941_0680, 0xa940_0e82 }, // descending restores
        .{ 0xa901_7e9f, 0xa900_0680 }, // descending stores, xzr
        .{ 0xf940_0280, 0xf940_0694 }, // second overwrites base
        .{ 0xf900_029f, 0xf900_0680 }, // xzr store
    };
    for (pairs) |pair| {
        for ([_]u64{ 0, 1, 2, 3, 64, 64 }) |budget| {
            const o = try p.program(&.{ pair[0], pair[1], S.nop, S.svc }, S.code);
            try S.t.expect(o[0].f != 0 or o[0].g != 0);
            p.a.regs.x[0] = 0x1_0000_0001;
            p.a.regs.x[1] = 0x1234_5678_fedc_ba98;
            try p.check(budget);
        }
    }
    // Changed bases (including writeback) cannot share the translation.
    for ([_]u32{ 0xa940_0694, 0xa940_5280, 0xa8c1_0694, 0xa981_0694, 0xf940_0294 }) |first| {
        const o = try p.program(&.{ first, 0xa941_0e82, S.svc }, S.code);
        try S.t.expectEqual(0, o[0].f);
        try p.check(64);
    }
}

test "a64 tier v26: stop on SMC, invalidation, block and page ends, and handback into second slot" {
    const S = V26;
    var p = try S.init();
    defer p.deinit();
    const replacement: u64 = (@as(u64, S.svc) << 32) | 0xd280_0543; // mov x3,#42
    // A store through the alias changes the next instruction. Neither an
    // address+store nor a pair of stores may run the stale suffix.
    for ([_]bool{ false, true }) |first_store| {
        const a: u32 = if (first_store) 0xf900_0280 else S.add8;
        const b: u32 = if (first_store) 0xf900_0681 else 0xf900_0100;
        const o = try p.program(&.{ a, b, S.nop, S.svc, S.svc }, S.code);
        try S.t.expect(o[0].f != 0 or o[0].g != 0);
        p.a.regs.x[20] = S.alias + @as(u64, if (first_store) 4 else 8);
        p.a.regs.x[0] = replacement;
        try p.check(64);
        try S.t.expectEqual(42, p.a.regs.x[3]);
    }
    const last = S.code + 4092;
    const end = try p.program(&.{S.adrp8}, last);
    try S.t.expect(end.len == 1 and end[0].g == 0);
    try p.check(4);
    try S.t.expectEqual(last + 4, p.a.regs.pc);
    var words: [max_block + 2]u32 = @splat(S.nop);
    words[max_block - 1] = S.adrp8;
    words[max_block] = 0xf940_0108;
    words[max_block + 1] = S.svc;
    const full = try p.program(&words, S.code);
    try S.t.expect(full.len == max_block and full[max_block - 1].g == 0);
    try p.check(128);

    // Re-enter at the second Op as compiled code does on a slow load.
    const o = try p.program(&.{ S.adrp8, 0xf940_0108, 0xd65f_03c0, S.svc }, S.code);
    try S.t.expect(o[0].g != 0);
    p.a.regs.x[8] = S.data + 8;
    p.a.regs.pc = 0;
    const x: [*]u64 = @ptrCast(&p.a.regs.x);
    const res = opexec.runOps(o.ptr + 1, x, p.a.cpu, S.code + 12, S.code, 3, 0);
    try S.t.expectEqual(opexec.Next.done, res.next);
    try S.t.expectEqual(std.mem.readInt(u64, p.a.at(S.data + 8)[0..8], .little), p.a.regs.x[8]);
}

test "a64 tier v26: CNTVCT counts both slots and a doorbell stops a fused self loop" {
    const S = V26;
    var p = try S.init();
    defer p.deinit();
    const base = p.a.cpu.icount;
    _ = try p.program(&.{ S.adrp8, 0xf940_0100, S.mov01, 0xaa00_03e2, 0xd53b_e043, S.svc }, S.code);
    try p.check(100);
    try S.t.expectEqual(base + 4, p.a.regs.x[3]);
    if (kwemu.stats_on) {
        const hist = &p.a.cpu.priv.stats.op_hist;
        try S.t.expectEqual(2, hist[@intFromEnum(ops.H.mov)]);
        try S.t.expectEqual(1, hist[@intFromEnum(ops.H.ldr64_i)]);
    }

    // Ring through a fused STR, then MOV + RET to this block's start.
    // The full remaining budget must not authorize even one extra pass.
    _ = try p.program(&.{ S.adrp8, 0xb900_0100, 0xaa00_03e1, 0xd65f_03c0 }, S.code);
    for ([_]*S.Machine{ &p.a, &p.b }) |m| {
        @memset(m.at(S.data)[0..4], 0);
        m.cpu.irq_pending = @ptrCast(@alignCast(m.at(S.data).ptr));
    }
    p.a.regs.x[0] = 1;
    p.a.regs.x[30] = S.code;
    const before = p.a.cpu.icount;
    try p.check(1000);
    try S.t.expectEqual(S.mach.EV_INTERRUPT, p.a.cpu.ev.kind);
    try S.t.expectEqual(before + 4, p.a.cpu.icount);
    try S.t.expectEqual(S.code, p.a.regs.pc);
}

test "a64 tier v26: randomized dependent sequences vs the reference interpreter" {
    const S = V26;
    var p = try S.init();
    defer p.deinit();
    var gen = std.Random.DefaultPrng.init(0xaced_2600);
    const r = gen.random();
    for (0..1024) |trial| {
        var words: [25]u32 = undefined;
        var i: usize = 0;
        while (i < words.len - 1) : (i += 2) {
            const rd: u32 = r.uintLessThan(u32, 16);
            const rn: u32 = if (r.boolean()) rd else r.uintLessThan(u32, 16);
            const rt: u32 = if (r.boolean()) rd else r.uintLessThan(u32, 16);
            const sf: u32 = if (r.boolean()) 0x8000_0000 else 0;
            const inv: u32 = if (r.boolean()) 0x0100_0000 else 0;
            const l: u32 = if (r.boolean()) 0x0040_0000 else 0;
            const base: u32 = if (r.boolean()) 20 << 5 else 31 << 5;
            const off = r.uintLessThan(u32, 16);
            const pair: [2]u32 = switch (r.uintLessThan(u32, 7)) {
                0 => .{ 0x1100_0000 | sf | base | rd | (off << 10), 0xb900_0000 | sf | l | (rd << 5) | rt },
                1 => .{ 0x2a00_03e0 | sf | (rn << 16) | rd, 0xaa00_03e0 | (rd << 16) | rt },
                2 => .{ 0xa900_0000 | l | base | rd | (rt << 10), 0xa901_0000 | l | base | rt | (rn << 10) },
                3 => .{ 0xf900_0000 | l | base | rd, 0xf900_0400 | l | base | rt },
                4 => .{ 0x6b00_0000 | sf | (rn << 16) | (rd << 5) | rt, 0x5400_0040 | off },
                5 => .{ 0xb940_0000 | sf | base | rd | (off << 10), 0x3400_0040 | sf | inv | rd },
                else => .{ 0x9000_0040 | rd, 0xf940_0000 | (rd << 5) | rt | (off << 10) },
            };
            words[i] = pair[0];
            words[i + 1] = pair[1];
        }
        words[words.len - 1] = S.svc;
        _ = try p.program(&words, S.code);
        for (p.a.regs.x[0..16]) |*v| v.* = r.int(u64);
        p.a.regs.nzcv = r.int(u32) & 0xf000_0000;
        try p.check(if (trial % 2 == 0) 96 else r.uintLessThan(u64, 29));
    }
}

// Standalone benchmark for "python3 kw-v26-baseline.py --bench OFF ON".
// Run the predecoded block without JIT or lookup inside the timed interval.
// JS calls once per batch. These exports exist only in the benchmark module.
const std = @import("std");
const Machine = @import("a64/machine.zig").Machine;
const tier = @import("a64/tier.zig");
const ops = @import("a64/ops.zig");
const opexec = @import("a64/opexec.zig");
const kwemu = @import("emu/kwemu.zig");

const pc = 0x10000;
const object = 0x18000;
const top = 0x21000;
const synthetic = [_]u32{
    0xa901_4ff4, 0xa902_7bfd, // stp x20,x19,[sp,#16]; stp x29,x30,[sp,#32]
    0x9000_0048, 0xf940_0109, // adrp x8,object; ldr x9,[x8]
    0xf940_050a, 0xb400_008a, // ldr x10,[x8,#8]; cbz x10, ...
    0x9100_410b, 0xf900_0169, // add x11,x8,#16; str x9,[x11]
    0x9100_410c, 0xf940_018d, // add x12,x8,#16; ldr x13,[x12]
    0xeb09_01bf, 0x5400_0041, // cmp x13,x9; b.ne ...
    0x9100_05ad, 0xb400_004d, // add x13,x13,#1; cbz x13, ...
    0xf100_05ad, 0x5400_0040, // subs x13,x13,#1; b.eq ...
    0xf240_01bf, 0x5400_0040, // tst x13,#1; b.eq ...
    0xaa0d_03e0, 0xaa0a_03e1, // mov x0,x13; mov x1,x10
    0xa942_7bfd, 0xa941_4ff4, // ldp x29,x30,[sp,#32]; ldp x20,x19,[sp,#16]
    0x9100_c3ff, 0xd65f_03c0, // add sp,sp,#48; ret
};

// Actual words from hello.m, built by build-hello.sh's arm64 iOS -Os clang
// command. -[Hello viewDidLoad] at +0x98 through its first BL, followed by
// the objc_msgSendSuper2 stub at +0x7b0. Map stand-ins for the GOT, ivars
// and stack. End at BR x16, before any UIKit or Objective-C runtime code.
const view_did_load = [_]u32{
    0xd104_83ff, 0x6d0b_23e9, 0xa90c_6ffc, 0xa90d_67fa,
    0xa90e_5ff8, 0xa90f_57f6, 0xa910_4ff4, 0xa911_7bfd,
    0x9104_43fd, 0xaa00_03f5, 0x9000_0028, 0xf940_ed08,
    0xf940_0108, 0xf819_03a8, 0x9000_0048, 0xf945_a508,
    0xa905_23e0, 0x9000_0048, 0xf943_6101, 0x9101_43e0,
    0x9400_01b2,
};
const msg_send_super = [_]u32{ 0x9000_0030, 0xf940_a610, 0xd61f_0200 };

var space: [kwemu.cpu_size + 256 * 1024]u8 align(4096) = undefined;
var machine: Machine = undefined;
var block: *kwemu.Block = undefined;
var initial_sp: u64 = undefined;

fn put(addr: u64, v: u64) void {
    std.mem.writeInt(u64, machine.at(addr)[0..8], v, .little);
}

export fn setup(which: u32) u32 {
    var allocator = std.heap.FixedBufferAllocator.init(&space);
    machine = Machine.initSize(allocator.allocator(), 128 * 1024) catch unreachable;
    machine.mapData(0x14000, 1);
    machine.mapData(object, 1);
    machine.mapData(top - 4096, 1);
    put(object, 7);
    put(object + 8, 2);
    put(0x141d8, object);
    put(0x14148, 0x30000);
    machine.regs.x[30] = 0x30000;
    initial_sp = top - 48;
    switch (which) {
        0 => machine.code(pc, &synthetic),
        1 => {
            initial_sp = top;
            machine.code(pc, &.{});
            machine.regs.pc += 0x98;
            @memcpy(machine.at(pc + 0x98)[0 .. view_did_load.len * 4], std.mem.asBytes(&view_did_load));
            @memcpy(machine.at(pc + 0x7b0)[0 .. msg_send_super.len * 4], std.mem.asBytes(&msg_send_super));
        },
        else => unreachable,
    }
    block = machine.cpu.lookupIn(tier.Blocks, machine.regs.pc) catch unreachable;
    return block.ninsn;
}

export fn batch(iterations: u32) u64 {
    const cpu = machine.cpu;
    const o = cpu.opArena(ops.Op) + cpu.opIndex(block.op);
    const x: [*]u64 = @ptrCast(&machine.regs.x);
    var sum: u64 = 0;
    for (0..iterations) |_| {
        machine.regs.pc = 0;
        machine.regs.sp = initial_sp;
        machine.regs.x[0] = object;
        const r = @call(.never_inline, opexec.runOps, .{ o, x, cpu, block.end_pc, block.pc, block.ninsn, 0 });
        if (r.next != .done or machine.regs.pc != 0x30000) @trap();
        sum +%= machine.regs.x[0] +% machine.regs.x[1] +% machine.regs.sp +% machine.regs.nzcv;
    }
    return sum;
}
