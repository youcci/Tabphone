// SPDX-License-Identifier: GPL-2.0-only
// In each patched tree: zig test kw-v29-mem-test.zig, then zig build test
// -Dkwemu-jit=true -Dkwemu-jit-threshold=262144. The latter runs Integration
// in all six real wasm64 JIT configurations; memory32 code runs here, op by
// op, and in a64-test.mjs and test-v26-emitter.mjs.
const std = @import("std");
const t = std.testing;
const v29 = @import("src/emu/kwv29_mem.zig");

const W = struct {
    pub const call_indirect = 0x11;
    pub const i32_load = 0x28;
    pub const i64_load = 0x29;
    pub const i32_store = 0x36;
    pub const i64_ne = 0x52;
    pub const i64_gt_u = 0x56;
    pub const i32_add = 0x6a;
    pub const i32_and = 0x71;
    pub const i32_shr_u = 0x76;
    pub const i64_add = 0x7c;
    pub const i64_and = 0x83;
    pub const i64_shr_u = 0x88;
    pub const i32_wrap = 0xa7;
    pub const i64_ext_u = 0xad;
};
const at: v29.Layout = .{ .tlb_r = 0x2a10, .mask = 16383 << 4, .fill_fn = 0x91_0008, .span_flag = 0x91_0050, .x = 0, .cpu = 1, .va = 2, .entry = 3 };
const tlb_w = at.tlb_r + (16384 << 4);
const code_flag = 1 << 63;
const saved = 4; // a local for a cached `add`

const Entry = struct { tag: u64 = std.math.maxInt(u64), add: u64 = 0 };
const Value = union(enum) { i32: u32, i64: u64 };

/// Runs code as it is emitted, on one address, and fails on what does not
/// validate or loads outside of what it may.
const Fake = struct {
    mem32: bool,
    table: bool = true,
    cpu: u64,
    va: u64,
    /// The entry of va's index, in the read or the write TLB.
    tlb: u64 = at.tlb_r,
    entry: Entry,
    /// What the helper finds: 0, or va's host address.
    filled: ?Entry = null,
    locals: [8]Value = @splat(.{ .i64 = 0 }),
    stack: [8]Value = undefined,
    n: usize = 0,
    left_arm: bool = false,
    flag: ?u32 = null,
    calls: usize = 0,
    count: [256]usize = @splat(0),

    fn push(f: *Fake, v: Value) void {
        f.stack[f.n] = v;
        f.n += 1;
    }
    fn pop(f: *Fake) Value {
        f.n -= 1;
        return f.stack[f.n];
    }
    fn address(f: *Fake, off: u64) u64 {
        const v = f.pop();
        return (if (f.mem32) v.i32 else v.i64) + off - f.cpu;
    }
    pub fn get(f: *Fake, l: u32) void {
        f.push(f.locals[l]);
    }
    pub fn tee(f: *Fake, l: u32) void {
        f.locals[l] = .{ .i64 = f.stack[f.n - 1].i64 };
    }
    pub fn k32(f: *Fake, v: i32) void {
        f.push(.{ .i32 = @bitCast(v) });
    }
    pub fn k64(f: *Fake, v: u64) void {
        f.push(.{ .i64 = v });
    }
    pub fn addr(f: *Fake) void {
        if (f.mem32) f.op(W.i32_wrap);
    }
    pub fn uleb(f: *Fake, v: u64) void {
        std.debug.assert(v == 0 and f.n < 8);
    }
    pub fn hintBr(f: *Fake, likely: bool) void {
        std.debug.assert(likely);
        f.left_arm = f.pop().i32 != 0;
    }
    pub fn mem(f: *Fake, op_: u8, alignment: u8, off: u64) void {
        std.debug.assert(alignment == @as(u8, if (op_ == W.i64_load) 3 else 2));
        if (op_ == W.i32_store) {
            f.flag = f.pop().i32;
            std.debug.assert(f.address(off) == at.span_flag);
            return;
        }
        const a = f.address(off);
        const e = f.tlb + ((f.va >> 12) & 16383) * 16;
        const v = if (a == e) f.entry.tag else if (a == e + 8) f.entry.add else if (a == at.fill_fn) @as(u64, 77) else unreachable;
        f.push(if (op_ == W.i64_load) .{ .i64 = v } else .{ .i32 = @truncate(v) });
    }
    pub fn op(f: *Fake, o: u8) void {
        f.count[o] += 1;
        switch (o) {
            W.i32_wrap => return f.push(.{ .i32 = @truncate(f.pop().i64) }),
            W.i64_ext_u => return f.push(.{ .i64 = f.pop().i32 }),
            W.call_indirect => {
                std.debug.assert(if (f.mem32) f.pop().i32 == 77 else f.pop().i64 == 77);
                const size = f.pop().i64;
                std.debug.assert(f.pop().i64 == f.va and f.pop().i64 == f.cpu and f.pop().i64 == 5);
                f.calls += 1;
                const e = f.filled orelse return f.push(.{ .i64 = 0 });
                if ((f.va & 4095) + size > 4096) return f.push(.{ .i64 = 0 });
                f.entry = e;
                return f.push(.{ .i64 = f.va +% e.add });
            },
            else => {},
        }
        const y = f.pop();
        const x = f.pop();
        f.push(switch (o) {
            W.i32_add => .{ .i32 = x.i32 +% y.i32 },
            W.i32_and => .{ .i32 = x.i32 & y.i32 },
            W.i32_shr_u => .{ .i32 = x.i32 >> @intCast(y.i32) },
            W.i64_add => .{ .i64 = x.i64 +% y.i64 },
            W.i64_and => .{ .i64 = x.i64 & y.i64 },
            W.i64_shr_u => .{ .i64 = x.i64 >> @intCast(y.i64) },
            W.i64_ne => .{ .i32 = @intFromBool(x.i64 != y.i64) },
            W.i64_gt_u => .{ .i32 = @intFromBool(x.i64 > y.i64) },
            else => unreachable,
        });
    }
};
const Tlb = v29.Checks(Fake, W, at);

/// As jitcore.zig's tlbCheckRaw puts the parts together. null: handed back.
fn check(f: *Fake, size: u64, kind: v29.Kind) ?u64 {
    f.locals[at.x] = .{ .i64 = 5 };
    f.locals[at.cpu] = .{ .i64 = f.cpu };
    f.locals[at.va] = .{ .i64 = f.va };
    Tlb.miss(f, f.tlb, size);
    if (f.pop().i32 != 0) {
        Tlb.fill(f, f.tlb, size, kind);
        if (!f.left_arm) return null;
    }
    Tlb.host(f, f.tlb, saved);
    return operand(f);
}
fn operand(f: *Fake) u64 {
    const v = f.pop();
    std.debug.assert(f.n == 0);
    return if (f.mem32) v.i32 else v.i64;
}
fn low(f: *const Fake, v: u64) u64 {
    return if (f.mem32) @as(u32, @truncate(v)) else v;
}

test "v29: checks find v27's entry and host address, at any address and on both memories" {
    var prng = std.Random.DefaultPrng.init(29);
    const r = prng.random();
    for (0..40000) |i| {
        const mem32 = i & 1 == 0;
        const size = ([_]u64{ 1, 2, 4, 8, 16, 32, 100, 1024 })[r.uintLessThan(usize, 8)];
        const page = switch (r.uintLessThan(u32, 4)) {
            0 => r.int(u64), // a tagged pointer, or no address at all
            1 => @as(u64, 0) -% 4096,
            else => r.uintLessThan(u64, 1 << 48),
        } & ~@as(u64, 4095);
        const va = page + (if (r.boolean()) r.uintLessThan(u64, 4096) else 4095 - r.uintLessThan(u64, size));
        const host = r.uintLessThan(u64, 1 << 20) << 12;
        // At the very end of a memory32, where a sum of offsets must not wrap.
        const cpu: u64 = if (r.boolean()) (4 << 30) - (24 << 20) else r.uintLessThan(u64, 1000) << 12;
        const mapped: Entry = .{ .tag = va >> 12, .add = host -% (va & ~@as(u64, 4095)) };
        const write = r.boolean();
        var f: Fake = .{ .mem32 = mem32, .cpu = cpu, .va = va, .entry = mapped, .tlb = if (write) tlb_w else at.tlb_r };
        const other = r.uintLessThan(u32, 4);
        if (other == 0) f.entry.tag ^= @as(u64, 1) << r.intRangeAtMost(u6, 14, 51);
        if (other == 1) f.entry.tag |= code_flag; // a store to a page with decoded code
        const in_page = (va & 4095) + size <= 4096;
        if (r.boolean()) f.filled = mapped;
        const missed = other < 2 and f.entry.tag != mapped.tag or !in_page;
        const refills = v29.refill and !write and in_page and f.filled != null;
        const got = check(&f, size, .one);
        try t.expectEqual(if (!missed or refills) low(&f, host + (va & 4095)) else null, got);
        try t.expectEqual(@intFromBool(v29.refill and !write and missed), f.calls);
        try t.expectEqual(null, f.flag);
        if (got == null) continue;
        // The next access to the page takes the kept `add`.
        const adds = f.count[W.i64_add];
        Tlb.cached(&f, saved);
        try t.expectEqual(got.?, operand(&f));
        // No i64 sum is wrapped to make an address.
        if (mem32) try t.expectEqual(@intFromBool(!v29.mem32), f.count[W.i64_add] - adds);
        if (mem32 and v29.mem32) try t.expectEqual(@intFromBool(size > 1), f.count[W.i64_add]);
    }
}

test "v29: a shared check says whether it crossed the page end, and without a table nothing is called" {
    if (!v29.coalesce) return error.SkipZigTest;
    for ([_]bool{ false, true }) |mem32| {
        for ([_]u64{ 4096 - 24, 4096 - 23, 100 }) |off| {
            const va = 0x7000_0000 + off;
            var f: Fake = .{ .mem32 = mem32, .table = false, .cpu = 4096, .va = va, .entry = .{}, .filled = .{ .tag = va >> 12 } };
            try t.expectEqual(null, check(&f, 24, .span));
            try t.expectEqual(@intFromBool(off == 4096 - 23), f.flag.?);
            try t.expectEqual(0, f.calls);
        }
    }
}

test "v29: only a block whose shared checks keep crossing a page end loses them" {
    var mark: u32 = 0;
    // One in 2^14 instructions is what they are worth.
    for (0..100) |i| try t.expect(!v29.straddled(&mark, i << 15));
    for (1..v29.span_limit) |i| try t.expect(!v29.straddled(&mark, (1 << 40) + i));
    try t.expect(v29.straddled(&mark, 1 << 40));
    try t.expectEqual(v29.narrow, mark);
    // For good, also for a module that was on its way.
    try t.expect(v29.straddled(&mark, 1 << 50));
    try t.expectEqual(v29.narrow, mark);
    try t.expect(v29.markIndex(std.math.maxInt(u64)) < v29.n_marks);
}

pub fn Integration(comptime mach: type, comptime kwemu: type, comptime jc: type, comptime kt: type) type {
    return struct {
        const Machine = mach.Machine;
        const pc0 = 0x10000;
        const data = 0x40000; // three pages, then none
        const edge = data + 4096;
        const last = data + 3 * 4096;
        const svc = mach.svc0;

        // Words. Offsets of ldr and str are unscaled and signed.
        const Size = enum(u32) { b = 0x38000000, h = 0x78000000, w = 0xb8000000, x = 0xf8000000, d = 0xfc000000, q = 0x3c800000 };
        fn str(s: Size, rt: u32, rn: u32, off: i32) u32 {
            return @intFromEnum(s) | (@as(u32, @bitCast(off)) & 511) << 12 | rn << 5 | rt;
        }
        fn ldr(s: Size, rt: u32, rn: u32, off: i32) u32 {
            return str(s, rt, rn, off) | 1 << 22;
        }
        fn ldpq(rt: u32, rt2: u32, rn: u32, off: u32) u32 {
            return 0xad400000 | (off / 16) << 15 | rt2 << 10 | rn << 5 | rt;
        }
        fn addi(rd: u32, rn: u32, v: u32) u32 {
            return 0x91000000 | v << 10 | rn << 5 | rd;
        }
        /// subs xn, xn, #1; b.ne to the start of the `body` words before.
        fn loop(rn: u32, body: u32) [2]u32 {
            return .{ 0xf1000400 | rn << 5 | rn, 0x54000001 | ((0 -% (body + 1)) & 0x7ffff) << 5 };
        }

        /// The same program on the JIT and on the reference.
        const Pair = struct {
            m: [2]Machine,

            fn init(words: []const u32) !Pair {
                var p: Pair = .{ .m = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) } };
                for (&p.m) |*m| {
                    m.code(pc0, words);
                    m.mapData(data, 3);
                    for (0..3) |k| for (m.at(data + k * 4096)[0..4096], 0..) |*b, i| {
                        b.* = @truncate(i *% 31 +% (i >> 8) *% 7 +% k);
                    };
                }
                return p;
            }
            fn deinit(p: *Pair) void {
                for (&p.m) |*m| m.deinit();
                jc.clearGlobalCompiled();
            }
            fn flush(p: *Pair) void {
                for (&p.m) |*m| m.cpu.flushAll();
            }
            /// From the start with x0 and x1; how often it was handed back.
            fn run(p: *Pair, x0: u64, x1: u64) !u64 {
                const before = p.m[0].cpu.priv.jit.handbacks;
                for (&p.m) |*m| {
                    m.regs.pc = pc0;
                    m.regs.x[0] = x0;
                    m.regs.x[1] = x1;
                }
                const ev = p.m[0].run(10000);
                try t.expectEqual(p.m[1].runRef(10000), ev);
                try t.expectEqualSlices(u8, std.mem.asBytes(&p.m[1].regs), std.mem.asBytes(&p.m[0].regs));
                try t.expectEqualSlices(u8, std.mem.asBytes(&p.m[1].cpu.ev), std.mem.asBytes(&p.m[0].cpu.ev));
                try t.expectEqualSlices(u8, p.m[1].mem[0..@intCast(p.m[1].next)], p.m[0].mem[0..@intCast(p.m[0].next)]);
                try t.expect(p.m[0].cpu.priv.jit.compiles != 0);
                return p.m[0].cpu.priv.jit.handbacks - before;
            }
        };
        fn fills() bool {
            return v29.refill and jc.table_ok;
        }

        test "a64 jit v29: a load that misses the TLB fills it and runs on" {
            for ([_]Size{ .b, .h, .w, .x, .d, .q }) |s| {
                var p = try Pair.init(&.{ ldr(s, 2, 0, 8), addi(5, 5, 1), ldr(s, 3, 1, -8), svc });
                defer p.deinit();
                for (0..3) |_| {
                    p.flush();
                    const n = try p.run(data + 40, edge + 3000);
                    try t.expectEqual(fills(), n == 0);
                    try t.expectEqual(0, try p.run(data + 48, edge + 3008));
                }
            }
        }

        test "a64 jit v29: V loads across a page end run on, integer loads are handed back" {
            const cases = .{
                .{ ldr(.d, 2, 0, 0), 8, true },     .{ ldr(.q, 2, 0, 0), 16, true },
                .{ ldpq(2, 3, 0, 0), 32, true },    .{ ldpq(4, 4, 0, 0), 32, true },
                .{ ldr(.x, 2, 0, 0), 8, false },    .{ ldr(.h, 2, 0, 0), 2, false },
                .{ 0x3cc10402, 16, true }, // ldr q2, [x0], #16
                .{ 0xa9400c02, 16, false }, // ldp x2, x3, [x0]
            };
            inline for (cases) |k| {
                var p = try Pair.init(&.{ k[0], addi(5, 0, 1), svc });
                defer p.deinit();
                for ([_]bool{ true, false }) |cold| {
                    for (1..k[1]) |n| {
                        if (cold) p.flush() else _ = try p.run(edge, 0); // the second page is cached last
                        const back = try p.run(edge - n, 0);
                        if (fills()) try t.expectEqual(k[2], back == 0);
                    }
                    // The cached page is the first one, not the copy.
                    try t.expectEqual(fills() or !cold, try p.run(edge - 64, 0) == 0);
                }
            }
        }

        test "a64 jit v29: loads that fault are the interpreter's, with nothing done" {
            for ([_]u32{ ldr(.x, 2, 0, 0), ldr(.q, 2, 0, 0), ldpq(2, 3, 0, 0) }, [_]u64{ 8, 16, 32 }) |word, size| {
                var p = try Pair.init(&.{ addi(5, 5, 1), word, addi(6, 6, 1), svc });
                defer p.deinit();
                for ([_]u64{ last, last - 1, last - size + 1, data - 1, 0, 0 -% @as(u64, 4), 1 << 50 }) |va| {
                    p.flush();
                    try t.expectEqual(1, try p.run(va, 0));
                    try t.expectEqual(mach.EV_FAULT, @as(u32, p.m[0].cpu.ev.kind));
                    _ = try p.run(last - size, 0);
                    // The same with the first page of a straddle in the TLB.
                    _ = try p.run(va, 0);
                }
                // A page that was taken away.
                _ = try p.run(edge, 0);
                for (&p.m) |*m| m.unmap(edge);
                _ = try p.run(edge, 0);
                try t.expectEqual(mach.EV_FAULT, @as(u32, p.m[0].cpu.ev.kind));
            }
        }

        test "a64 jit v29: stores into code are seen, also when a load came first" {
            // ldr w2, [x0]; add w2, w2, #0x400; str w2, [x0]; the word at x0
            // is the add after next.
            const words = [_]u32{ ldr(.w, 2, 0, 0), 0x11100042, str(.w, 2, 0, 0), 0x14000001, addi(7, 7, 1), svc };
            var p = try Pair.init(&words);
            defer p.deinit();
            for (&p.m) |*m| m.map(pc0, m.paOf(pc0), 2 | 4 | 8);
            var want: u64 = 0;
            for (1..30) |i| {
                if (i % 7 == 0) p.flush();
                _ = try p.run(pc0 + 16, 0);
                want += i + 1;
                try t.expectEqual(want, p.m[0].regs.x[7]);
            }
        }

        test "a64 jit v29: a load, a store and negative offsets share one check, which narrows where it straddles" {
            // One block: x0 - 16 .. x0 + 24.
            var p = try Pair.init(&.{ ldr(.x, 2, 0, -16), addi(2, 2, 1), str(.x, 2, 0, -16), ldr(.x, 3, 0, 8), str(.x, 3, 0, 16), svc });
            defer p.deinit();
            const st = &p.m[0].cpu.priv.jit;
            _ = try p.run(data + 64, 0);
            _ = try p.run(edge + 64, 0);
            // The span ends with the page: hits, however often.
            for (0..40) |_| try t.expectEqual(0, try p.run(edge - 24, 0));
            // No access crosses the page end, only the shared check does.
            const compiles = st.compiles;
            var backs: u64 = 0;
            for (0..40) |_| backs += try p.run(edge - 8, 0);
            if (v29.coalesce) {
                try t.expectEqual(v29.span_limit, backs);
                try t.expectEqual(v29.narrow, st.spans[v29.markIndex(pc0)]);
                try t.expectEqual(compiles + 1, st.compiles);
            } else {
                try t.expectEqual(0, backs);
            }
            try t.expectEqual(0, st.span_flag);
            try t.expect(st.caps & jc.cap_narrow == 0);
        }

        test "a64 jit v29: one shared check is emitted for a read-modify-write" {
            var sizes: [2]u64 = undefined;
            for (&sizes, 0..) |*n, k| {
                var p = try Pair.init(&.{ ldr(.x, 2, 0, 0), addi(2, 2, 1), str(.x, 2, @intCast(k), 0), svc });
                defer p.deinit();
                _ = try p.run(data, edge);
                n.* = p.m[0].cpu.priv.jit.max_bytes;
            }
            if (v29.coalesce) try t.expect(sizes[0] + 60 < sizes[1]);
        }

        test "a64 jit v29: hoisted loop loads see the loop's stores, code pages and unmapped pages" {
            // x5 += [x0]; [x1] = x5; ten times.
            const words = [_]u32{ 0xd2800140 | 10, ldr(.x, 2, 0, 0), 0x8b0200a5, str(.x, 5, 1, 0) } ++ loop(10, 3) ++ .{svc};
            var p = try Pair.init(&words);
            defer p.deinit();
            for ([_][2]u64{
                .{ data + 8, edge + 8 },   .{ data + 8, data + 8 }, // the store changes what is loaded
                .{ data + 8, data + 12 },  .{ edge - 4, data + 8 }, // no hoist: the load straddles
                .{ data + 8, edge - 4 },   .{ last, data },
                .{ data, last },           .{ data + 8, edge + 8 },
            }) |x| {
                for ([_]bool{ true, false, false }) |cold| {
                    if (cold) p.flush();
                    _ = try p.run(x[0], x[1]);
                }
            }
            // Warm write TLB, cold read TLB: the loop's check fills it.
            for (&p.m) |*m| {
                m.cpu.flushAll();
                try m.cpu.probe(edge, .write);
            }
            try t.expectEqual(fills(), try p.run(data, edge) == 0);
            // The loop's store hits decoded code on the loop's own page.
            for (&p.m) |*m| m.map(pc0, m.paOf(pc0), 2 | 4 | 8);
            _ = try p.run(data, pc0 + 2048); // no code there
            for (&p.m) |*m| m.regs.x[5] = 0xd503201f_d503201f -% 10 *% std.mem.readInt(u64, m.at(data)[0..8], .little);
            _ = try p.run(data, pc0 + 32);
        }

        // ---- random programs --------------------------------------------------------

        /// x9 near a page end (now and then an unmapped or read-only page
        /// after it), then a few accesses around it, some in a loop.
        fn cluster(r: std.Random, out: []u32, pc: u64) usize {
            _ = pc;
            const near = r.uintLessThan(u32, 96);
            out[0] = switch (r.uintLessThan(u32, 8)) {
                0, 1 => addi(9, 20, 4032 - 64 + near),
                2, 3 => addi(9, 21, 3584 - 64 + near),
                4 => addi(9, 31, 2048 - 64 + near), // unmapped after it
                5 => addi(9, 24, 0),
                else => addi(9, 22, near * 8),
            };
            var n: usize = 1;
            const loops = r.uintLessThan(u32, 3) == 0;
            if (loops) {
                out[n] = 0xd2800000 | (1 + r.uintLessThan(u32, 6)) << 5 | 10; // movz x10, #1..6
                n += 1;
            }
            const start = n;
            for (0..2 + r.uintLessThan(usize, 7)) |_| {
                const s = r.enumValue(Size);
                const off = r.intRangeAtMost(i32, -5, 5) * 8 + (if (r.uintLessThan(u32, 4) == 0) r.intRangeAtMost(i32, -7, 7) else 0);
                const rt = r.uintLessThan(u32, 8);
                out[n] = switch (r.uintLessThan(u32, 12)) {
                    0...4 => ldr(s, rt, 9, off),
                    5...8 => str(s, rt, 9, off),
                    9 => ldpq(rt, rt + 1, 9, 16 * r.uintLessThan(u32, 3)),
                    10 => if (loops) addi(rt, rt, 3) else ldr(.x, 9, 9, off), // the base changes
                    else => 0x8b000000 | rt << 16 | rt << 5 | (rt ^ 1), // add
                };
                n += 1;
            }
            if (loops) {
                out[n..][0..2].* = loop(10, @intCast(n - start));
                n += 2;
            }
            return n;
        }

        test "a64 jit v29: clusters of accesses at page ends match the reference" {
            for ([_]bool{ false, true }) |warm| {
                for (1..4) |seed| {
                    try kt.kind(.str64_i, cluster, .{ .words = 40, .rounds = 400, .budget = 3000, .warm_tlb = warm, .seed = seed });
                    try kt.kind(.ldr_q_i, cluster, .{ .words = 12, .rounds = 400, .budget = 3000, .warm_tlb = warm, .seed = seed });
                }
            }
        }

        test "a64 jit v29: struct kw_cpu keeps its size" {
            try t.expectEqual(24 << 20, kwemu.cpu_size);
            try t.expect(@sizeOf(kwemu.Cpu) <= kwemu.cpu_size);
        }
    };
}
