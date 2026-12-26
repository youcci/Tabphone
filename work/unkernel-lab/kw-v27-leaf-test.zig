// SPDX-License-Identifier: GPL-2.0-only
//! Tests of kw-v27-leaf.py: leaves of other pages in the caller's block
//! (tier.zig decode, kwemu.Leaf, b_far). `zig build test` runs them natively
//! (interpreter) and as wasm64 with the JIT, where every block compiles on
//! its first entry. The reference is always run.runRef, which fetches every
//! instruction from memory.

const std = @import("std");
const t = std.testing;
const c = @import("../common.zig");
const ops = @import("../ops.zig");
const tier = @import("../tier.zig");
const kwemu = @import("../../emu/kwemu.zig");
const jc = @import("../../emu/jitcore.zig");
const mach = @import("../machine.zig");
const tt = @import("../tier_tests.zig");
const Machine = mach.Machine;
const Cpu = kwemu.Cpu;
const A = tt.A;

const RX = 2 | 8;
const RW = 2 | 4;

const home = 0x10000; // the caller's page
const leaf = 0x20000; // leaf pages from here
const alias = 0x30000; // the leaf pages, writable
const data = 0x40000;
const patch = 0x50000; // str w1, [x0]; ic ivau, x0; svc
const poke = 0x51000; // str w1, [x0]; svc

fn rel(from: u64, to: u64) i32 {
    return @intCast(@divExact(@as(i64, @bitCast(to -% from)), 4));
}
fn bl(from: u64, to: u64) u32 {
    return A.bl(rel(from, to));
}
fn b(from: u64, to: u64) u32 {
    return A.b(rel(from, to));
}
fn adrp(rd: u32, from: u64, to: u64) u32 {
    const p: u32 = @truncate((to >> 12) -% (from >> 12));
    return 0x9000_0000 | (p & 3) << 29 | (p >> 2 & 0x7ffff) << 5 | rd;
}
/// The shared cache's branch island at `at`.
fn island(at: u64, to: u64) [3]u32 {
    return .{ adrp(16, at, to), A.addi(16, 16, @truncate(to & 0xfff)), A.br(16) };
}

/// The decoded block at `pc`, null if there is none.
fn blockAt(cpu: *Cpu, pc: u64) ?*kwemu.Block {
    for (cpu.priv.blocks[kwemu.blockSet(pc)..][0..2]) |*x| if (x.pc == pc and x.op != kwemu.op_gone) return x;
    return null;
}
fn leavesAt(cpu: *Cpu, pc: u64) usize {
    return if (blockAt(cpu, pc)) |x| cpu.leaves(x).len else 0;
}
/// Every pass through the block at `pc` runs compiled, where there is a JIT.
fn hot(cpu: *Cpu, pc: u64) bool {
    return !jc.enabled or blockAt(cpu, pc).?.jx.st >= jc.compiled;
}

/// Two machines with the same memory: [0] runs the tier, [1] the reference loop.
const Pair = struct {
    m: [2]Machine,

    fn init(size: usize) !Pair {
        var p: Pair = .{ .m = .{ try Machine.initSize(t.allocator, size), try Machine.initSize(t.allocator, size) } };
        p.code(patch, &.{ A.strw(1, 0, 0), A.icivau(0), A.isb, A.svc });
        p.code(poke, &.{ A.strw(1, 0, 0), A.svc });
        for (&p.m) |*m| m.mapData(data, 1);
        return p;
    }
    fn deinit(p: *Pair) void {
        for (&p.m) |*m| m.deinit();
    }
    fn code(p: *Pair, va: u64, words: []const u32) void {
        for (&p.m) |*m| m.code(va, words);
    }
    /// Leaf page `n`, with a writable alias.
    fn leafPage(p: *Pair, n: u64) void {
        for (&p.m) |*m| {
            const pa = m.frame();
            m.map(leaf + n * 4096, pa, RX);
            m.map(alias + n * 4096, pa, RW);
        }
    }
    fn put(p: *Pair, va: u64, words: []const u32) void {
        for (&p.m) |*m| @memcpy(m.at(va)[0 .. words.len * 4], std.mem.sliceAsBytes(words));
    }
    fn go(p: *Pair, pc: u64) void {
        for (&p.m) |*m| m.regs.pc = pc;
    }
    /// Run up to `budget` instructions on both: whatever a guest or a kernel can see
    /// is the same (registers, flags, memory, event with its fault address, count).
    fn run(p: *Pair, budget: u64) !u32 {
        const T = &p.m[0];
        const R = &p.m[1];
        const e = T.run(budget);
        const n = T.cpu.icount - R.cpu.icount;
        if (e == mach.EV_BUDGET) try t.expectEqual(budget, n);
        try t.expectEqual(R.runRef(if (e == mach.EV_BUDGET or e == mach.EV_SYSCALL) n else n + 1), e);
        try t.expectEqual(R.cpu.icount, T.cpu.icount);
        try t.expectEqualSlices(u8, std.mem.asBytes(&R.regs), std.mem.asBytes(&T.regs));
        if (e != mach.EV_BUDGET) try t.expectEqualDeep(R.cpu.ev, T.cpu.ev);
        try t.expect(std.mem.eql(u8, R.mem[0..@intCast(R.next)], T.mem[0..@intCast(T.next)]));
        return e;
    }
};

/// Calls of the four shapes on three leaf pages, in a loop of x5 passes.
fn shapes(p: *Pair) void {
    for (0..3) |n| p.leafPage(n);
    p.code(home, &.{
        A.addi(0, 0, 1),
        bl(home + 4, leaf + 0x100), // a leaf
        A.addi(2, 30, 0),
        bl(home + 12, leaf + 0x1200), // an island to a leaf that may leave early
        A.addi(6, 30, 0),
        bl(home + 20, leaf + 0x200), // a leaf with a tail call to another page
        A.subsi(5, 5, 1),
        A.cbnz(5, -7),
        A.svc,
    });
    p.put(leaf + 0x100, &.{ A.ldrx(1, 20, 0), A.addi(1, 1, 3), A.strx(1, 20, 0), A.ret });
    p.put(leaf + 0x1200, &island(leaf + 0x1200, leaf + 0x2300));
    p.put(leaf + 0x2300, &.{ A.cbz(3, 3), A.addi(4, 4, 1), A.ret, A.movz(4, 7, 0), A.ret });
    p.put(leaf + 0x200, &.{ A.addi(7, 7, 1), b(leaf + 0x204, leaf + 0x2400) });
    p.put(leaf + 0x2400, &.{ A.addi(7, 7, 2), A.ret });
    for (&p.m) |*m| {
        m.regs.x[3] = 1;
        m.regs.x[5] = 400;
        m.regs.x[20] = data;
    }
}
const shapes_len = 1 + 5 + 1 + 1 + 3 + 3 + 1 + 1 + 2 + 2 + 2;

test "a64 tier: v27 leaves of other pages run inside the caller's block, at any budget" {
    var p = try Pair.init(2 << 20);
    defer p.deinit();
    shapes(&p);
    var rng = std.Random.DefaultPrng.init(27);
    while (try p.run(1 + rng.random().uintLessThan(u64, 3 * shapes_len)) != mach.EV_SYSCALL) {
        // Now and then the leaf at 0x2300 leaves by its side exit.
        for (&p.m) |*m| m.regs.x[3] = m.regs.x[5] % 5;
    }
    const cpu = p.m[0].cpu;
    try t.expectEqual(3, leavesAt(cpu, home));
    try t.expectEqual(shapes_len, blockAt(cpu, home).?.ninsn);
    try t.expect(hot(cpu, home));
}

test "a64 tier: v27 with the limit 0 blocks end where v26's do" {
    tier.leaf_test = 0;
    defer tier.leaf_test = tier.leaf_max;
    var p = try Pair.init(2 << 20);
    defer p.deinit();
    shapes(&p);
    while (try p.run(100) != mach.EV_SYSCALL) {}
    const cpu = p.m[0].cpu;
    for ([_]u64{ home, home + 8, leaf + 0x100, leaf + 0x200, leaf + 0x1200 }, [_]u8{ 2, 2, 4, 2, 3 }) |pc, n| {
        try t.expectEqual(0, leavesAt(cpu, pc));
        try t.expectEqual(n, blockAt(cpu, pc).?.ninsn);
    }
}

test "a64 tier: v27 what is a leaf: its size, X30, calls, and pages that share an exec-TLB set" {
    const max = tier.leaf_max;
    var long: [max + 1]u32 = @splat(A.addi(1, 1, 1));
    long[max] = A.ret;
    const Case = struct { words: []const u32, at: u64 = leaf + 0x40, inlined: bool = false };
    for ([_]Case{
        .{ .words = long[1..], .inlined = true },
        .{ .words = &long },
        .{ .words = &.{ A.addi(30, 30, 0), A.ret } },
        .{ .words = &.{ 0xd503_233f, A.ret } }, // paciasp
        .{ .words = &.{ 0xd503_241f, A.ret }, .inlined = true }, // bti
        .{ .words = &.{ 0xd53b_d041, A.ret }, .inlined = true }, // mrs x1, tpidr_el0
        .{ .words = &.{ A.bl(2), A.svc, A.ret } },
        .{ .words = &.{ 0xd503_3bbf, A.ret } }, // dmb ish
        .{ .words = &.{A.svc} },
        .{ .words = &.{ A.addi(1, 1, 1), A.ret }, .at = home + (kwemu.tlb_n << 12) + 0x40 },
        .{ .words = &.{ A.addi(1, 1, 1), A.ret }, .at = leaf },
        .{ .words = &.{ A.addi(1, 1, 1), A.ret }, .at = leaf + 0xff8, .inlined = true },
        .{ .words = &.{ A.addi(1, 1, 1), A.addi(1, 1, 1) }, .at = leaf + 0xff8 }, // runs off the page
    }) |case| {
        var p = try Pair.init(2 << 20);
        defer p.deinit();
        var words: [1024]u32 = @splat(A.ret);
        @memcpy(words[@intCast((case.at & 0xfff) / 4)..][0..case.words.len], case.words);
        p.code(case.at & ~@as(u64, 0xfff), &words);
        p.code((case.at & ~@as(u64, 0xfff)) + 0x1000, &.{A.ret});
        p.code(home, &.{ bl(home, case.at), A.svc });
        for (0..4) |_| {
            p.go(home);
            while (try p.run(1000) != mach.EV_SYSCALL) {}
        }
        errdefer std.debug.print("leaf {any} at {x}\n", .{ case.words, case.at });
        try t.expectEqual(@intFromBool(case.inlined), leavesAt(p.m[0].cpu, home));
        try t.expect(hot(p.m[0].cpu, home)); // with a leaf or without
    }
}

test "a64 tier: v27 faults in an inlined leaf, and of its page, are precise" {
    var p = try Pair.init(2 << 20);
    defer p.deinit();
    shapes(&p);
    const cpu = p.m[0].cpu;
    try t.expectEqual(mach.EV_BUDGET, try p.run(20 * shapes_len));
    try t.expectEqual(3, leavesAt(cpu, home));
    // The leaf's load and its store.
    for ([_]u64{ data, alias + 0x10_0000 }, 0..) |va, k| {
        const pa = [2]u64{ p.m[0].paOf(data), p.m[1].paOf(data) };
        for (&p.m) |*m| if (k == 0) m.unmap(va) else m.map(data, m.paOf(data), 2);
        try t.expectEqual(mach.EV_FAULT, try p.run(1000));
        try t.expectEqual(leaf + 0x100 + 8 * k, p.m[0].regs.pc);
        try t.expectEqual(home + 8, p.m[0].regs.x[30]);
        for (&p.m, pa) |*m, x| m.map(data, x, RW);
        try t.expectEqual(mach.EV_BUDGET, try p.run(20 * shapes_len));
    }
    // Each leaf page not mapped, not executable, and back.
    for (0..3) |n| for ([_]u64{ 0, 2 }) |prot| {
        const va = leaf + n * 4096;
        const pa = [2]u64{ p.m[0].paOf(va), p.m[1].paOf(va) };
        try t.expectEqual(3, leavesAt(cpu, home));
        for (&p.m, pa) |*m, x| if (prot == 0) m.unmap(va) else m.map(va, x, prot);
        try t.expectEqual(mach.EV_FAULT, try p.run(1000));
        try t.expectEqual(va, p.m[0].regs.pc & ~@as(u64, 0xfff));
        try t.expectEqual(p.m[0].regs.pc, cpu.ev.addr);
        for (&p.m, pa) |*m, x| m.map(va, x, RX);
        try t.expectEqual(mach.EV_BUDGET, try p.run(20 * shapes_len));
    };
}

/// How the instructions of a leaf page change.
const Change = enum {
    store, // by a store of this CPU, without IC IVAU
    ivau, // behind this CPU's back, then its IC IVAU
    other_cpu, // by another CPU's store and IC IVAU
    flush, // by the kernel, then the flush of the page
    remap, // another frame
};

test "a64 tier: v27 a changed leaf never runs stale" {
    for (std.enums.values(Change)) |how| {
        var p = try Pair.init(4 << 20);
        defer p.deinit();
        const T = &p.m[0];
        for (0..3) |n| p.leafPage(n);
        // Every result goes into x10, so one stale instruction stays visible. The
        // caller's flags are dead until a new leaf reads them.
        const mix = 0x9b0b_014a; // madd x10, x10, x11, x0
        p.code(home, &.{ A.subsi(12, 12, 1), bl(home + 4, leaf + 0x40), mix, bl(home + 12, leaf + 0x1080), mix, A.b(-5) });
        p.put(leaf + 0x40, &.{ A.movz(0, 1, 0), A.addi(0, 0, 1), A.subsi(13, 14, 5), A.ret });
        p.put(leaf + 0x1080, &island(leaf + 0x1080, leaf + 0x2000 + 4 * 64));
        var table: [512]u32 = @splat(A.ret);
        for (0..256) |k| table[2 * k] = A.addi(0, 0, @intCast(k));
        p.put(leaf + 0x2000, table[0..512]);
        for (&p.m) |*m| {
            m.regs.x[11] = 31;
            m.regs.x[12] = 1 << 40;
        }
        const other = try T.newCpu();
        defer T.freeCpu(other);
        var rng = std.Random.DefaultPrng.init(@intFromEnum(how));
        const r = rng.random();
        var inlined: usize = 0;
        for (0..400) |i| {
            try t.expectEqual(mach.EV_BUDGET, try p.run(1 + r.uintLessThan(u64, 200)));
            if (blockAt(T.cpu, home)) |x| {
                if (cpuLeaves(T.cpu, x) and hot(T.cpu, home)) inlined += 1;
            }
            // A constant, the caller's carry, an ADD, or where the island goes.
            const word, const at: u64 = switch (r.uintLessThan(u32, 4)) {
                0 => .{ A.movz(0, @intCast(i), 0), 0x40 },
                1 => .{ 0x9a9f_37e0, 0x40 }, // cset x0, cs
                2 => .{ A.addi(0, 0, @intCast(i)), 0x44 },
                else => .{ A.addi(16, 16, 8 * r.uintLessThan(u32, 256)), 0x1084 },
            };
            const page = at & ~@as(u64, 0xfff);
            for (&p.m, 0..) |*m, k| {
                const ref = k == 1;
                const saved = m.regs;
                const count = m.cpu.icount;
                m.regs.x[0] = alias + at;
                m.regs.x[1] = word;
                switch (how) {
                    .store, .ivau, .other_cpu => if (ref) {
                        std.mem.writeInt(u32, m.at(alias + at)[0..4], word, .little);
                    } else if (how == .other_cpu) {
                        var regs = m.regs;
                        regs.pc = patch;
                        other.budget = 100;
                        try t.expectEqual(mach.EV_SYSCALL, tier.run(other, &regs));
                    } else {
                        if (how == .ivau) std.mem.writeInt(u32, m.at(alias + at)[0..4], word, .little);
                        m.regs.pc = if (how == .ivau) patch else poke;
                        try t.expectEqual(mach.EV_SYSCALL, m.run(100));
                    },
                    .flush => {
                        std.mem.writeInt(u32, m.at(alias + at)[0..4], word, .little);
                        m.cpu.flushRange(leaf + page, leaf + page + 4096);
                    },
                    .remap => {
                        const pa = m.frame();
                        @memcpy(m.bytes(pa), m.bytes(m.paOf(leaf + page)));
                        std.mem.writeInt(u32, m.bytes(pa)[@intCast(at & 0xfff)..][0..4], word, .little);
                        m.map(leaf + page, pa, RX);
                        m.map(alias + page, pa, RW);
                    },
                }
                m.regs = saved;
                m.cpu.icount = count;
            }
        }
        errdefer std.debug.print("{t}: {d} of 400\n", .{ how, inlined });
        try t.expect(inlined > 100);
    }
}
/// Whether `x` is trusted and so are its leaves, of which it has some.
fn cpuLeaves(cpu: *Cpu, x: *kwemu.Block) bool {
    for (cpu.leaves(x)) |l| if (!cpu.genCurrent(l.va, l.gen)) return false;
    return cpu.leaves(x).len != 0 and cpu.genCurrent(x.pc, x.tgen);
}

/// One word of the page at `leaf` through its alias, by a store of this CPU.
fn store(m: *Machine, at: u64, word: u32) !void {
    m.regs.x[0] = alias + at;
    m.regs.x[1] = word;
    m.regs.pc = poke;
    try t.expectEqual(mach.EV_SYSCALL, m.run(100));
}
fn call(m: *Machine, pc: u64) !u64 {
    m.regs.x[30] = poke + 4; // SVC
    m.regs.pc = pc;
    try t.expectEqual(mach.EV_SYSCALL, m.run(100));
    return m.regs.x[0];
}

test "a64 jit: v27 a leaf loses its mark at a nursery reset or an eviction, and is changed then" {
    // Before the reset, others take the leaf's exec-TLB entry, the caller's, or none.
    const How = enum { leaf_reset, home_reset, reset, eviction };
    for (std.enums.values(How)) |how| {
        var p = try Pair.init(96 << 20);
        defer p.deinit();
        const m = &p.m[0];
        p.leafPage(0);
        p.put(leaf, &.{ A.movz(0, 1, 0), A.ret, A.movz(0, 1, 0), A.ret });
        m.code(home, &.{ A.cbz(3, 2), bl(home + 4, leaf + 8), A.svc });
        for (1..3) |k| m.code(home + k * (kwemu.tlb_n << 12), &.{ A.movz(0, 9, 0), A.svc });
        // Code that shares the leaf's exec-TLB set, and its set of code marks.
        for (1..11) |k| {
            m.next = std.mem.alignForward(u64, m.next, 8 << 20) + (m.paOf(leaf) & 0x7f_ffff);
            m.code(leaf + k * (kwemu.tlb_n << 12), &.{ A.movz(0, 9, 0), A.svc });
        }
        // The first pass leaves before the call, so the leaf has no block of its own.
        _ = try call(m, home);
        m.regs.x[3] = 1;
        for (0..4) |_| try t.expectEqual(1, try call(m, home));
        try t.expectEqual(1, leavesAt(m.cpu, home));
        try t.expect(hot(m.cpu, home));
        // Two pages take an exec-TLB entry; some of ten a mark.
        const host = @intFromPtr(m.at(leaf).ptr);
        for (0..1000) |k| {
            if (switch (how) {
                .leaf_reset, .home_reset => k == 2,
                .reset => true,
                .eviction => !m.cpu.isMarked(host),
            }) break;
            const page: u64 = if (how == .home_reset) home else leaf;
            try t.expectEqual(9, try call(m, page + (1 + k % 10) * (kwemu.tlb_n << 12)));
        }
        if (how != .eviction) m.cpu.resetNursery();
        if (how != .reset) try t.expect(!m.cpu.isMarked(host));
        errdefer std.debug.print("{t}\n", .{how});
        // Nothing watches this store. Then another block marks the leaf's page again.
        try store(m, 8, A.movz(0, 2, 0));
        try t.expectEqual(2, try call(m, leaf + 8));
        try t.expectEqual(2, try call(m, home));
        for (0..3) |_| try t.expectEqual(2, try call(m, home));
        try t.expectEqual(1, leavesAt(m.cpu, home));
    }
}

test "a64 jit: v27 a leaf page that lost its exec-TLB entry costs no lookup and no chain" {
    var p = try Pair.init(2 << 20);
    defer p.deinit();
    const m = &p.m[0];
    m.code(leaf, &.{ 0, 0, A.movz(0, 1, 0), A.ret });
    m.code(home, &.{ bl(home, leaf + 8), A.svc });
    for (1..3) |k| m.code(leaf + k * (kwemu.tlb_n << 12), &.{ A.movz(0, 9, 0), A.svc });
    for (0..4) |_| try t.expectEqual(1, try call(m, home));
    const x = blockAt(m.cpu, home).?;
    try t.expect(cpuLeaves(m.cpu, x) and hot(m.cpu, home));
    for (1..3) |k| try t.expectEqual(9, try call(m, leaf + k * (kwemu.tlb_n << 12)));
    try t.expect(!cpuLeaves(m.cpu, x));
    const before = x.*;
    const chain = if (jc.enabled) m.cpu.priv.jit.chain_epoch else 0;
    try t.expectEqual(1, try call(m, home));
    try t.expect(cpuLeaves(m.cpu, x));
    try t.expectEqual(before, x.*);
    try t.expectEqual(chain, if (jc.enabled) m.cpu.priv.jit.chain_epoch else 0);
    // The copies of objc_msgSend in the shared cache do not even compete.
    var sets = std.StaticBitSet(kwemu.tlb_n).initEmpty();
    for (0..64) |k| sets.set(kwemu.xset((0x1_8800_0800 + k * (128 << 20)) >> 12));
    try t.expectEqual(64, sets.count());
}

test "a64 jit: v27 a block takes its leaves in after its first passes, and is not compiled without them" {
    if (!jc.enabled) return error.SkipZigTest; // at the second pass then, as in the other tests
    var p = try Pair.init(2 << 20);
    defer p.deinit();
    const m = &p.m[0];
    const jit = &m.cpu.priv.jit;
    const th = 1000;
    jit.threshold = th;
    for (0..2) |n| p.leafPage(n);
    p.put(leaf + 8, &.{ A.movz(0, 1, 0), A.ret });
    // `other` goes on to the caller if x3 is 0.
    const other = leaf + 0x1000;
    const caller = other + 16;
    p.put(other, &.{ A.addi(6, 6, 1), A.cbz(3, 3), A.movz(0, 9, 0), A.svc });
    p.put(caller, &.{ A.addi(5, 5, 1), bl(caller + 4, leaf + 8), A.svc });
    for (1..jc.first_passes) |k| {
        // Looked up again, and decoded again, it goes on counting.
        if (k == 2) m.cpu.flushAll();
        if (k == 4) m.cpu.resetNursery();
        try t.expectEqual(1, try call(m, caller));
        try t.expectEqual(0, leavesAt(m.cpu, caller));
        try t.expectEqual(2 * (jc.first_passes - k), blockAt(m.cpu, caller).?.jx.st);
    }
    try t.expectEqual(1, try call(m, caller));
    try t.expectEqual(1, leavesAt(m.cpu, caller));
    try t.expectEqual(th - 2 * jc.first_passes - 5, blockAt(m.cpu, caller).?.jx.st);

    // A region of `other` does not take the caller, which it branches to, before that.
    m.cpu.resetCache();
    for (1..jc.first_passes) |_| try t.expectEqual(1, try call(m, other));
    // Another block that wants its place takes 1/16 of its progress, on this scale too.
    var ways = [2]kwemu.Block{ blockAt(m.cpu, caller).?.*, blockAt(m.cpu, other).?.* };
    ways[1].jx.st = th;
    try t.expectEqual(1, jc.victim(m.cpu, &ways, 0));
    try t.expectEqual(2, ways[0].jx.st);
    m.regs.x[3] = 1;
    while (!hot(m.cpu, other)) try t.expectEqual(9, try call(m, other));
    try t.expect(!hot(m.cpu, caller));
    m.regs.x[3] = 0;
    while (!hot(m.cpu, caller)) try t.expectEqual(1, try call(m, other));
    try t.expectEqual(1, leavesAt(m.cpu, caller));

    // Nor does a compile of the whole page. Five passes of 4 instructions and six of 3
    // (the caller's and its SVC) are 38: the caller's 7th is due for one.
    m.cpu.resetCache();
    jit.page_heat_thresh = 40;
    jit.page_heat = @splat(0);
    m.regs.x[3] = 1;
    for (0..5) |_| _ = try call(m, other);
    for (0..6) |_| _ = try call(m, caller);
    try t.expect(!hot(m.cpu, caller));
    try t.expectEqual(1, try call(m, caller));
    try t.expectEqual(1, leavesAt(m.cpu, caller));
    try t.expect(hot(m.cpu, caller) and hot(m.cpu, other));
    jit.page_heat_thresh = 0;

    // Without its call it counts like any other block.
    m.cpu.resetCache();
    _ = try call(m, caller);
    try store(m, 0x1014, A.nop);
    _ = try call(m, caller);
    try t.expectEqual(th - 3, blockAt(m.cpu, caller).?.jx.st);

    // A host without a JIT counts nothing: the second pass.
    jit.threshold = jc.never;
    try store(m, 0x1014, bl(caller + 4, leaf + 8));
    m.cpu.resetCache();
    for (0..2) |k| {
        try t.expectEqual(1, try call(m, caller));
        try t.expectEqual(k, leavesAt(m.cpu, caller));
    }
}

test "a64 jit: v27 a leaf's new mark takes the caller's, and the caller changes itself" {
    var p = try Pair.init(96 << 20);
    defer p.deinit();
    const m = &p.m[0];
    // The caller, its leaf and ten other pages, all in one set of eight code marks.
    // The caller goes on after the call in another chunk of 64 bytes.
    const others = 0x100_0000;
    const caller = home + 0x3c;
    const at = m.next & 0x7f_ffff;
    for (0..12) |k| {
        m.next = (@as(u64, 8 << 20) * k) + at;
        if (k == 0) {
            const pa = m.frame();
            m.map(home, pa, RX);
            m.map(alias, pa, RW);
            @memcpy(m.at(caller)[0..20], std.mem.sliceAsBytes(&[_]u32{ bl(caller, leaf + 8), A.strw(1, 2, 0), A.nop, A.movz(0, 1, 0), A.svc }));
        } else m.code(if (k == 1) leaf else others + k * 4096, &.{ A.movz(0, 9, 0), A.svc, A.nop, A.ret });
    }
    var rng = std.Random.DefaultPrng.init(8);
    var ran: usize = 0;
    for (0..400) |_| {
        // The caller as it was, decoded with its leaf, compiled and trusted.
        try store(m, 0x48, A.movz(0, 1, 0));
        m.regs.x[2] = data;
        for (0..3) |_| try t.expectEqual(1, try call(m, caller));
        try t.expectEqual(1, leavesAt(m.cpu, caller));
        // Other pages mark their code until the leaf's mark is gone.
        while (m.cpu.isMarked(@intFromPtr(m.at(leaf).ptr))) _ = try call(m, others + (2 + rng.random().uintLessThan(u64, 10)) * 4096);
        ran += @intFromBool(m.cpu.isMarked(@intFromPtr(m.at(home).ptr)));
        m.regs.x[1] = A.movz(0, 2, 0);
        m.regs.x[2] = alias + 0x48;
        try t.expectEqual(2, try call(m, caller));
    }
    try t.expect(ran > 100);
}

test "a64 tier: v27 a leaf page that is another in each process, and changes while its process sleeps" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const code = [_][]const u32{ &.{ bl(home, leaf + 8), A.svc }, &.{ A.strw(1, 0, 0), A.svc } };
    var shared: [2]u64 = undefined;
    for (&shared, code) |*pa, words| {
        pa.* = m.frame();
        @memcpy(m.bytes(pa.*)[0 .. 4 * words.len], std.mem.sliceAsBytes(words));
    }
    const roots = [2]u64{ m.root, m.frame() };
    var own: [2]u64 = undefined;
    for (roots, &own) |root, *pa| {
        m.root = root;
        pa.* = m.frame();
        for ([_]u64{ home, poke, leaf }, [_]u64{ shared[0], shared[1], pa.* }) |va, frame| m.map(va, frame, RX);
    }
    var want = [2]u64{ 1, 2 };
    for (0..40) |k| {
        // The processes in turn: a switch keeps every epoch, so only the frame tells the
        // pages apart. Then one of them, whose frame was written elsewhere meanwhile.
        const who = if (k < 20) k & 1 else 0;
        if (k < 2 or k >= 20) {
            want[who] += 100;
            @memcpy(m.bytes(own[who])[8..16], std.mem.sliceAsBytes(&[_]u32{ A.movz(0, @intCast(want[who]), 0), A.ret }));
            kwemu.bumpGlobalTlbEpoch();
        }
        kwemu.setPgdSwitch(m.cpu, roots[who]);
        for (0..4) |_| try t.expectEqual(want[who], try call(&m, home));
        try t.expectEqual(1, leavesAt(m.cpu, home));
    }
}

test "a64 tier: v27 another CPU changes a leaf that ran only inside its caller" {
    var p = try Pair.init(4 << 20);
    defer p.deinit();
    const m = &p.m[0];
    const other = try m.newCpu();
    defer m.freeCpu(other);
    m.code(home, &.{ A.cbz(3, 2), bl(home + 4, leaf + 8), A.svc });
    for (0..2) |k| {
        // A frame that no CPU ever ran code from. The second one has the words of the first.
        const pa = while (true) {
            const pa = m.frame();
            if (!m.cpu.hasGlobalCodePage(@intFromPtr(m.bytes(pa).ptr))) break pa;
        };
        @memcpy(m.bytes(pa)[8..16], std.mem.sliceAsBytes(&[_]u32{ A.movz(0, @intCast(k + 1), 0), A.ret }));
        m.map(leaf, pa, RX);
        m.map(alias, pa, RW);
        other.flushAll();
        // The first pass ever leaves before the call, the second one takes the leaf in.
        m.regs.x[3] = k;
        _ = try call(m, home);
        m.regs.x[3] = 1;
        try t.expectEqual(k + 1, try call(m, home));
        try t.expectEqual(1, leavesAt(m.cpu, home));
        var regs = m.regs;
        regs.x[0] = alias + 8;
        regs.x[1] = A.movz(0, @intCast(k + 2), 0);
        regs.pc = patch;
        other.budget = 100;
        try t.expectEqual(mach.EV_SYSCALL, tier.run(other, &regs));
        for (0..3) |_| try t.expectEqual(k + 2, try call(m, home));
        try t.expectEqual(1, leavesAt(m.cpu, home));
    }
}

test "a64 tier: v27 no instruction writes X30 unless mayWriteLr says so" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    m.mapData(data, 4);
    m.code(home, &.{A.nop});
    const word: *u32 = @ptrCast(@alignCast(m.at(home).ptr));
    var rng = std.Random.DefaultPrng.init(30);
    const r = rng.random();
    var ran: usize = 0;
    var buf: [3]u32 = undefined;
    for (0..1_000_000) |i| {
        word.* = if (i & 1 == 0) r.int(u32) else blk: {
            _ = tt.gen(r, &buf, 2);
            break :blk buf[2];
        };
        if (tier.mayWriteLr(word.*) or ops.decode(word.*, home).ends) continue;
        for (0..31) |k| m.regs.x[k] = data + 0x2000 + 16 * k;
        m.regs.sp = data + 0x2000;
        m.regs.pc = home;
        ran += @intFromBool(m.runRef(1) == mach.EV_BUDGET);
        errdefer std.debug.print("{x:0>8}\n", .{word.*});
        try t.expectEqual(data + 0x2000 + 16 * 30, m.regs.x[30]);
    }
    try t.expect(ran > 300_000);
}

// ---- KW_V27_OBJC_FUSE -------------------------------------------------------------

const fuse = @hasDecl(tier, "objc");
const heap = 0x60000; // two pages; the next one is not mapped
const send_at = 0x800; // from `leaf`; page offsets as in the shared cache
const split_at = 0x42c; // objc_msgSend again, its loop's end in a 64-byte chunk of its own
const retain_at = 0x16f0;
const release_at = 0x22f4;
const method = home + 0x800;

/// objc_msgSend, and retain and release of xN, on three leaf pages of SVC, where their
/// slow paths end: the pc tells which it was. At `home`: a retain and a release. At
/// home + 0x40: a message. Both first use the data pages, so that the TLB has them.
fn objcCode(p: *Pair, n: u32) void {
    const wrap = [_]u32{ 0x8b0b114d, 0x8b0c114c, 0xa8ff25b1, 0xeb01013f, 0x54fffec0, 0xf100013f, 0xfa4c11a0, 0x54ffff68, 0x14000108 };
    var retain = tier.objc.retain_words;
    var release = tier.objc.release_words;
    for ([_]*u32{ &retain[0], &retain[2], &retain[13], &release[0], &release[2], &release[14] }) |w| w.* ^= (n ^ 20) << 5;
    for ([_]*u32{ &retain[0], &release[0] }) |w| w.* ^= (n ^ 20) << 16;
    const exits: [1024]u32 = @splat(A.svc);
    for (0..3) |k| {
        p.leafPage(k);
        p.put(leaf + k * 4096, &exits);
    }
    for ([_]u64{ send_at, split_at }) |at| p.put(leaf + at, &(tier.objc.send_words ++ wrap));
    p.put(leaf + retain_at, &retain);
    p.put(leaf + release_at, &release);
    const warm = [_]u32{ A.ldrx(9, 29, 0), A.ldrx(9, 27, 0), A.strx(9, 29, 0), A.strx(9, 27, 0) };
    p.code(home, &(warm ++ .{ bl(home + 16, leaf + retain_at), bl(home + 20, leaf + release_at), A.svc }));
    p.put(home + 0x40, &(warm ++ .{ bl(home + 0x50, leaf + send_at), A.svc }));
    p.put(home + 0x80, &.{ bl(home + 0x80, leaf + split_at), A.svc });
    p.put(method, &.{A.ret});
    for (&p.m) |*m| m.mapData(heap, 2);
    p.put(heap + 0xc00, &.{A.svc});
}

/// An object, its class and the method cache of the class.
const World = struct {
    obj: u64 = heap + 8,
    class: u64 = heap + 0x100,
    isa: u64 = 5 << 56 | 1, // and the class
    flags: u64 = 4,
    cache: u64 = 3 << 48 | heap + 0x400,
    sel: u64 = 0x1_e800_0124,
    buckets: [32]u64, // imp, selector

    /// The usual kind, whose message is a hit in the third bucket it looks at.
    fn usual() World {
        var w: World = .{ .buckets = @splat(0) };
        w.sel = 0x1_e800_0123; // first bucket 3 of 4
        for ([_]u64{ 0x1_e800_0777, 0x1_e800_0888, w.sel }, 0..) |sel, k| w.buckets[2 * (3 - k) ..][0..2].* = .{ method, sel };
        return w;
    }
    fn random(r: std.Random) World {
        const sels = [_]u64{ 0x1_e800_0123, 0x1_e800_0a40, 0x1_e800_0b41, 0x1_e801_1f82, 0x1_e801_2003, 0x1_e802_0a44 };
        const counts = [_]u64{ 0, 1, 2, 3, 0x7f, 0xfe, 0xff };
        const places = [_]u64{ heap + 0x400, heap + 0xf80, heap + 0x1400 };
        var w: World = .{ .buckets = undefined };
        w.obj = switch (r.uintLessThan(u32, 40)) {
            0 => 0,
            1 => 1 << 63 | heap + 0x1000 + 8 * r.uintLessThan(u64, 8), // tagged
            2 => heap + 4,
            3 => heap + 0x2000,
            4 => heap + 0xffc,
            else => heap + 8 * r.uintLessThan(u64, 8),
        };
        if (seldom(r)) w.class = heap + 0x3000;
        w.isa = counts[r.uintLessThan(usize, counts.len)] << 56 | @as(u64, r.uintLessThan(u32, 4) / 3) << 55 | @intFromBool(!seldom(r));
        if (seldom(r)) w.isa |= r.int(u64) & 0x7f_f800_0000_0006;
        w.flags = (r.int(u64) & ~@as(u64, 4)) | if (seldom(r)) 0 else @as(u64, 4);
        w.cache = ((@as(u64, 1) << r.uintLessThan(u6, 5)) - 1) << 48 | @intFromBool(seldom(r)) |
            (if (seldom(r)) r.int(u64) & 0xffff_ffff_fff0 else places[r.uintLessThan(usize, places.len)]);
        w.sel = sels[r.uintLessThan(usize, sels.len)];
        for (0..16) |k| w.buckets[2 * k ..][0..2].* = .{
            if (seldom(r)) heap + 0x2000 else method,
            if (r.uintLessThan(u32, 8) == 0) 0 else sels[r.uintLessThan(usize, sels.len)],
        };
        return w;
    }
    fn seldom(r: std.Random) bool {
        return r.uintLessThan(u32, 24) == 0;
    }
    /// Into both machines, `obj` into x0 and xN.
    fn put(w: *const World, p: *Pair, n: u32) void {
        const buckets = w.cache & 0xffff_ffff_ffff; // odd with the bit of the other layout
        for (&p.m) |*m| {
            for (0..8) |k| for ([_]u64{ heap, heap + 0x1000 }) |at| words(m, at + 8 * k, &.{w.isa | w.class});
            words(m, heap + 0x110, &.{ w.cache, 0, w.flags });
            if (buckets >= heap + 16 and buckets < heap + 0x1f00) {
                words(m, buckets - 16, &.{ method, w.sel }); // no bucket
                words(m, buckets, &w.buckets);
            }
            m.regs.x[0] = w.obj;
            m.regs.x[1] = w.sel;
            m.regs.x[27] = (w.obj & 1 << 63) | (heap + 0x1300);
            m.regs.x[29] = heap + 0x300;
            m.regs.x[n] = w.obj;
        }
    }
    fn words(m: *Machine, va: u64, v: []const u64) void {
        const bytes = std.mem.sliceAsBytes(v);
        const first = @min(bytes.len, 4096 - (va & 4095));
        @memcpy(m.at(va)[0..first], bytes[0..first]);
        if (first < bytes.len) @memcpy(m.at(va + first)[0 .. bytes.len - first], bytes[first..]);
    }
};

test "a64 tier: v27 fused objc_msgSend, retain and release leave what their instructions do" {
    if (comptime !fuse) return error.SkipZigTest;
    tier.objc.taken = @splat(0);
    var rng = std.Random.DefaultPrng.init(0x0b1c);
    const r = rng.random();
    // x1, x16 and x17 change before the CAS, x2 too in a release: never fused.
    for ([_]u32{ 0, 1, 2, 3, 8, 15, 16, 17, 18, 19, 20, 28, 30 }) |n| {
        var p = try Pair.init(4 << 20);
        defer p.deinit();
        objcCode(&p, n);
        var prot: u64 = 0;
        for (0..2500) |i| {
            // Now and then a cold TLB, or a page where the CAS faults. At last one with code.
            const next: u64 = if (i == 2000) RW | 8 else if (World.seldom(r)) 2 else RW;
            if (next != prot or World.seldom(r)) for (&p.m) |*m| m.map(heap, m.paOf(heap), next);
            prot = next;
            if (i == 2000) {
                p.go(heap + 0xc00);
                try t.expectEqual(mach.EV_SYSCALL, try p.run(9));
            }
            for (&p.m) |*m| for (&m.regs.x, 0..) |*x, k| {
                x.* = 0x1234_5678_9abc_def0 *% (k + 3);
            };
            const w: World = .random(r);
            for ([_]u64{ home, home + 20, home + 0x40 }) |pc| { // both, the release alone, the message
                w.put(&p, n);
                p.go(pc);
                while (try p.run(1 + r.uintLessThan(u64, 120)) == mach.EV_BUDGET) {}
            }
        }
    }
    errdefer std.debug.print("{any}\n", .{tier.objc.taken});
    if (!jc.enabled) for (tier.objc.taken[1..]) |k| try t.expect(k > 3000);
}

test "a64 tier: v27 a fused function with any one word changed is not fused" {
    if (comptime !fuse) return error.SkipZigTest;
    var p = try Pair.init(4 << 20);
    defer p.deinit();
    objcCode(&p, 20);
    const T = &p.m[0];
    const other = try T.newCpu();
    defer T.freeCpu(other);
    const w: World = .usual();
    for ([_]struct { u64, u64, usize, usize }{
        .{ home + 0x40, send_at, tier.objc.send_words.len, 1 },
        .{ home + 0x80, split_at, tier.objc.send_words.len, 1 },
        .{ home, retain_at, tier.objc.retain_words.len, 2 },
        .{ home, release_at, tier.objc.release_words.len, 3 },
    }) |f| {
        const pc, const at, const len, const kind = f;
        for (0..4 * len) |k| {
            const va = at + 4 * (k / 4);
            const old = std.mem.readInt(u32, p.m[1].at(leaf + va)[0..4], .little);
            T.cpu.resetCache(); // one without its BR was no leaf, and a block looks only once
            for (0..3) |_| {
                w.put(&p, 20);
                p.go(pc);
                tier.objc.taken = @splat(0);
                try t.expectEqual(mach.EV_SYSCALL, try p.run(1000));
            }
            errdefer std.debug.print("function at {x}, word {d}, {any}\n", .{ at, k / 4, tier.objc.taken });
            if (!jc.enabled) try t.expectEqual(1, tier.objc.taken[kind]);
            // Another instruction, and then the old one again, by this CPU or another.
            for ([_]u32{ if (k & 1 == 0) A.nop else A.addi(9, 9, 1), old }) |word| {
                const saved = T.regs;
                const count = T.cpu.icount;
                if (k & 2 == 0) try store(T, va, word) else {
                    var regs = T.regs;
                    regs.x[0] = alias + va;
                    regs.x[1] = word;
                    regs.pc = patch;
                    other.budget = 100;
                    try t.expectEqual(mach.EV_SYSCALL, tier.run(other, &regs));
                }
                T.regs = saved;
                T.cpu.icount = count;
                std.mem.writeInt(u32, p.m[1].at(leaf + va)[0..4], word, .little);
                // The first pass drops the block, the second one runs the new one.
                for (0..2) |_| {
                    w.put(&p, 20);
                    p.go(pc);
                    tier.objc.taken = @splat(0);
                    _ = try p.run(100);
                    if (word != old) try t.expectEqual(0, tier.objc.taken[kind]);
                }
            }
        }
    }
}

// ---- the block fuzz of tier_tests.zig with programs full of leaf calls ------------

/// Functions of up to 12 random instructions, islands and stubs on all pages, and
/// calls and jumps to them everywhere.
fn overlay(r: std.Random, prog: []u32) void {
    const base = 0x10000;
    var at: [96]u32 = undefined;
    for (&at, 0..) |*f, k| {
        const n = r.uintLessThan(u32, 13);
        const i = r.uintLessThan(u32, @intCast(prog.len - 16));
        f.* = i;
        var j = i;
        while (j < i + n) {
            j += @intCast(tt.gen(r, prog[0 .. i + 14], j));
            // Fewer calls, traps and uses of X30 than the soup has.
            if (r.uintLessThan(u32, 8) != 0 and (tier.mayWriteLr(prog[j - 1]) or ops.decode(prog[j - 1], base).ends)) prog[j - 1] = A.addi(0, 1, 5);
        }
        const to = if (k == 0) i else at[r.uintLessThan(usize, k)];
        switch (r.uintLessThan(u32, 8)) {
            0 => prog[j] = b(4 * j, 4 * to),
            1 => prog[j..][0..3].* = island(base + 4 * j, base + 4 * to),
            2 => prog[j..][0..3].* = .{ adrp(1, base + 4 * j, base), A.addi(1, 1, 8), b(4 * (j + 2), 4 * to) },
            3 => prog[j] = A.br(dstOf(r)),
            else => prog[j] = A.ret,
        }
    }
    for (0..prog.len / 10) |_| {
        const i = r.uintLessThan(u32, @intCast(prog.len));
        const f = 4 * at[r.uintLessThan(usize, at.len)];
        prog[i] = if (r.uintLessThan(u32, 6) == 0) b(4 * i, f) else bl(4 * i, f);
    }
}
fn dstOf(r: std.Random) u32 {
    return r.uintLessThan(u32, 31);
}

const Remote = struct {
    var cpu: *Cpu = undefined;
    var changes: u64 = 0;
    var blocks: u64 = 0;

    /// Another CPU rewrites an instruction and says so with IC IVAU.
    fn step(r: std.Random, m: *[2]Machine) anyerror!void {
        if (r.uintLessThan(u32, 6) != 0) return;
        const T = &m[0];
        if (r.uintLessThan(u32, 40) == 0) for (&T.cpu.priv.blocks) |*x| {
            blocks += @intFromBool(x.pc != std.math.maxInt(u64) and x.op != kwemu.op_gone and T.cpu.leaves(x).len != 0);
            if (jc.enabled and x.jx.st >= jc.compiled) try t.expectEqual(0, x.flags & kwemu.block_again);
        };
        if (T.paOf(patch) == 0) for (m) |*x| {
            const pc = x.regs.pc;
            x.code(patch, &.{ A.strw(1, 0, 0), A.icivau(0), A.isb, A.svc });
            x.regs.pc = pc;
        };
        const va = 0x10000 + 4 * r.uintLessThan(u64, tt.code_pages * 1024);
        var word: [3]u32 = undefined;
        _ = tt.gen(r, &word, 2);
        cpu.phys_base = T.cpu.phys_base;
        kwemu.setPgd(cpu, T.root);
        var regs: c.Regs = .{ .pc = patch };
        regs.x[0] = va;
        regs.x[1] = word[2];
        cpu.budget = 100;
        try t.expectEqual(mach.EV_SYSCALL, tier.run(cpu, &regs));
        std.mem.writeInt(u32, m[1].at(va)[0..4], word[2], .little);
        changes += 1;
    }
};

test "a64 tier fuzz: v27 leaf calls on four pages, with another CPU that rewrites them" {
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    Remote.cpu = try m.newCpu();
    defer m.freeCpu(Remote.cpu);
    tt.code_pages = 4;
    tt.overlay = overlay;
    tt.kernel = Remote.step;
    defer {
        tt.code_pages = 2;
        tt.overlay = null;
        tt.kernel = null;
    }
    for (0..300) |seed| try tt.fuzzOne(t.allocator, 0x27_0000 + seed, 20_000);
    std.debug.print("a64 v27 fuzz: {d} changes by the other CPU, {d} blocks with leaves seen\n", .{ Remote.changes, Remote.blocks });
    try t.expect(Remote.changes > 1000 and Remote.blocks > 1000);
}
