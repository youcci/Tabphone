// SPDX-License-Identifier: GPL-2.0-only
// In each patched tree: zig test kw-v29-objc-fp-test.zig, then zig build test
// -Dkwemu-jit=true -Dkwemu-jit-threshold=262144. The latter runs Integration natively and
// in all six real wasm64 JIT configurations.
const std = @import("std");
const t = std.testing;
const c = @import("src/a64/common.zig");
const fa = @import("src/a64/fparith.zig");
const si = @import("src/a64/simd_int.zig");

/// Like Arm's pseudocode: element e of the result for Vd, Vn, Vm (`el`: by element).
fn dotLane(d: [4]u32, n: [16]u8, m: [16]u8, signed: bool, e: usize, el: ?usize) u32 {
    var sum: i64 = d[e];
    for (0..4) |k| {
        const a = n[4 * e + k];
        const b = m[4 * (el orelse e) + k];
        sum += if (signed) @as(i64, @as(i8, @bitCast(a))) * @as(i8, @bitCast(b)) else @as(i64, a) * b;
    }
    return @truncate(@as(u64, @bitCast(sum)));
}

fn number(r: std.Random, comptime F: type) F {
    const B = std.meta.Int(.unsigned, @bitSizeOf(F));
    const man = std.math.floatMantissaBits(F);
    const bias = std.math.floatExponentMax(F);
    const sign = @as(B, r.int(u1)) << (@bitSizeOf(F) - 1);
    const exp: B = switch (r.uintLessThan(u32, 4)) {
        0 => r.uintLessThan(B, 4),
        1 => 2 * bias + 1 - r.uintLessThan(B, 4),
        2 => bias / 2 + r.uintLessThan(B, 4), // products of these are tiny
        else => bias - 8 + r.uintLessThan(B, 16),
    };
    const frac: B = switch (r.uintLessThan(u32, 4)) {
        0 => 0,
        1 => @as(B, 1) << r.uintLessThan(std.math.Log2Int(B), man),
        2 => r.uintLessThan(B, 16) << (man - 4),
        else => r.int(B) & ((1 << man) - 1),
    };
    return @bitCast(sign | exp << man | frac);
}

/// vec.zig noFlagButIxc, one lane.
fn noFlagButIxc(r: anytype, factors: []const @TypeOf(r)) bool {
    const F = @TypeOf(r);
    var min: F = 2 * std.math.floatMin(F);
    for (factors) |f| if (f == 0) {
        min = 0;
    };
    return (factors.len == 0 or @abs(r) >= min) and @abs(r) < std.math.inf(F);
}

test "v29: a result that passes noFlagButIxc is Arm's and raised no flag but IXC" {
    var rng = std.Random.DefaultPrng.init(29);
    const r = rng.random();
    inline for (.{ f32, f64 }) |F| {
        const B = std.meta.Int(.unsigned, @bitSizeOf(F));
        var passed: [6]u32 = @splat(0);
        for (0..300_000) |_| {
            const a = number(r, F);
            const b = if (r.uintLessThan(u32, 8) == 0) -a else number(r, F);
            const d = if (r.uintLessThan(u32, 4) == 0) -a * b else number(r, F);
            const x: B = @bitCast(a);
            const y: B = @bitCast(b);
            inline for (0..6) |op| {
                var fl: u32 = 0;
                const got: F = switch (op) {
                    0 => a + b,
                    1 => a - b,
                    2 => a * b,
                    3 => a / b,
                    4 => @sqrt(a),
                    else => @mulAdd(F, a, b, d),
                };
                const want: B = switch (op) {
                    0 => fa.add(B, x, y, 0, &fl),
                    1 => fa.sub(B, x, y, 0, &fl),
                    2 => fa.mul(B, x, y, 0, &fl),
                    3 => fa.div(B, x, y, 0, &fl),
                    4 => fa.sqrt(B, x, 0, &fl),
                    else => fa.mulAdd(B, @bitCast(d), x, y, 0, &fl),
                };
                if (noFlagButIxc(got, switch (op) {
                    2, 5 => &.{ a, b },
                    3 => &.{a},
                    else => &.{},
                })) {
                    passed[op] += 1;
                    try t.expectEqual(want, @as(B, @bitCast(got)));
                    try t.expectEqual(0, fl & ~@as(u32, c.FPSR_IXC));
                }
            }
        }
        for (passed) |n| try t.expect(n > 50_000);
    }
}

test "v29: fmaExact takes no inexact result, and takes the usual exact ones" {
    var rng = std.Random.DefaultPrng.init(30);
    const r = rng.random();
    var exact: u32 = 0;
    for (0..400_000) |k| {
        // Every other one from small integers and fractions, as in layouts.
        const small = k % 2 == 0;
        var v: [3]f64 = undefined;
        for (&v) |*x| x.* = if (small) @as(f64, @floatFromInt(r.intRangeAtMost(i32, -4096, 4096))) / 8 else number(r, f64);
        const n, const m, const a = v;
        const got = @mulAdd(f64, n, m, a);
        if (!(@abs(got) >= 2 * std.math.floatMin(f64) and @abs(got) < 0x1p1022)) continue; // inRange
        const p = n * m;
        const s = p + a;
        const bb = s - p;
        const err = (p - (s - bb)) + (a - bb);
        const fine = n == 0 or m == 0 or (@as(u64, @bitCast(n)) << 1 >> 53) + (@as(u64, @bitCast(m)) << 1 >> 53) >= 1076;
        const pass = s == got and err == 0 and @mulAdd(f64, n, m, -p) == 0 and fine;
        var fl: u32 = 0;
        const want = fa.mulAdd(u64, @bitCast(a), @bitCast(n), @bitCast(m), 0, &fl);
        if (small) try t.expect(pass);
        if (!pass) continue;
        exact += 1;
        try t.expectEqual(want, @as(u64, @bitCast(got)));
        try t.expectEqual(0, fl);
    }
    try t.expect(exact > 200_000);
}

test "v29: the dot products are Arm's" {
    if (comptime !@hasDecl(si, "dot")) return error.SkipZigTest; // KW_V29_FP_V128=0
    var rng = std.Random.DefaultPrng.init(31);
    const r = rng.random();
    for (0..20_000) |k| {
        var v: [3][16]u8 = undefined;
        for (&v) |*x| for (x) |*b| {
            b.* = if (k % 2 == 0) r.int(u8) else ([_]u8{ 0, 1, 0x7f, 0x80, 0xff })[r.uintLessThan(usize, 5)];
        };
        for ([_]bool{ false, true }) |signed| for ([_]usize{ 2, 4 }) |lanes| {
            const got = c.lanes(u32, si.dot(@bitCast(v[0]), @bitCast(v[1]), @bitCast(v[2]), signed, lanes));
            for (got, 0..) |x, e| try t.expectEqual(if (e < lanes) dotLane(@bitCast(v[2]), v[0], v[1], signed, e, null) else 0, x);
        };
    }
}

pub fn Integration() type {
    return struct {
        const kwemu = @import("src/emu/kwemu.zig");
        const jc = @import("src/emu/jitcore.zig");
        const mach = @import("src/a64/machine.zig");
        const run = @import("src/a64/run.zig");
        const opexec = @import("src/a64/opexec.zig");
        const objc = @import("src/a64/objc.zig");
        const kt = @import("src/a64/jit/kindtest.zig");
        const vec = @import("src/a64/jit/vec.zig");
        const v27 = @import("src/a64/jit/kw-v27-leaf-test.zig");
        const A = @import("src/a64/tier_tests.zig").A;
        const Machine = mach.Machine;
        const World = v27.World;
        const svc = mach.svc0;

        // ---- objc_msgSend, objc_retain, objc_release -----------------------------------

        const Case = struct {
            name: []const u8,
            /// The compiled fast path does it; else the original's instructions.
            fast: bool,
            world: World,
            /// Run at `home` + this: a message (0x40) or a release (20).
            at: u64 = 0x40,
            /// The object's page: read-only for a fault in the CAS.
            prot: u64 = 2 | 4,
        };
        const sel = 0x1_e800_0002; // looked for in bucket 2 of 4, then in 1, 0 and 3
        /// A world whose cache has `sel` in bucket `at`, `empty` empty, and others in the rest.
        fn cached(at: usize, empty: ?usize) World {
            var w: World = .usual();
            w.sel = sel;
            for (0..4) |k| w.buckets[2 * k ..][0..2].* = .{ v27.method, if (k == at) sel else if (k == empty) 0 else 0x1_e800_0777 + k };
            return w;
        }
        fn world(change: anytype) World {
            var w = cached(2, null);
            inline for (@typeInfo(@TypeOf(change)).@"struct".fields) |f| @field(w, f.name) = @field(change, f.name);
            return w;
        }
        fn cases() [22]Case {
            const heap = v27.heap;
            const inline_rc = 5 << 56 | 1;
            return .{
                .{ .name = "hit in the first bucket", .fast = true, .world = cached(2, null) },
                .{ .name = "hit in the third bucket", .fast = true, .world = cached(0, null) },
                .{ .name = "miss: an empty bucket", .fast = false, .world = cached(0, 2) },
                .{ .name = "hit past the array's start", .fast = false, .world = cached(3, null) },
                .{ .name = "nil", .fast = false, .world = world(.{ .obj = 0 }) },
                .{ .name = "tagged", .fast = false, .world = world(.{ .obj = 1 << 63 | heap + 0x1000 }) },
                .{ .name = "a cache built into the shared cache", .fast = false, .world = world(.{ .cache = 3 << 48 | heap + 0x401 }) },
                .{ .name = "fault: the object", .fast = false, .world = world(.{ .obj = heap + 0x2000 }) },
                .{ .name = "fault: the class", .fast = false, .world = world(.{ .class = heap + 0x3000 }) },
                .{ .name = "fault: the buckets", .fast = false, .world = world(.{ .cache = 3 << 48 | heap + 0x2000 }) },
                .{ .name = "an object across pages", .fast = false, .world = world(.{ .obj = heap + 0xffc }) },
                .{ .name = "retain and release", .fast = true, .at = 0, .world = world(.{ .isa = inline_rc }) },
                .{ .name = "release", .fast = true, .at = 20, .world = world(.{ .isa = inline_rc }) },
                .{ .name = "retain: the count overflows", .fast = false, .at = 0, .world = world(.{ .isa = 0xff << 56 | 1 }) },
                .{ .name = "release: a side table", .fast = false, .at = 20, .world = world(.{ .isa = 0 << 56 | 1 << 55 | 1 }) },
                .{ .name = "release: dealloc", .fast = false, .at = 20, .world = world(.{ .isa = 1 }) },
                .{ .name = "release: the last count", .fast = false, .at = 20, .world = world(.{ .isa = 1 << 56 | 1 }) },
                .{ .name = "release: a raw isa", .fast = false, .at = 20, .world = world(.{ .isa = 5 << 56 }) },
                .{ .name = "retain: a class with its own", .fast = false, .at = 0, .world = world(.{ .flags = 0 }) },
                .{ .name = "retain: nil", .fast = false, .at = 0, .world = world(.{ .obj = 0 }) },
                .{ .name = "release: tagged", .fast = false, .at = 20, .world = world(.{ .obj = 1 << 63 | heap + 0x1000 }) },
                .{ .name = "release: fault in the CAS", .fast = false, .at = 20, .prot = 2, .world = world(.{ .isa = inline_rc }) },
            };
        }

        test "a64 jit: v29 compiled objc_msgSend, retain and release: hits run in place, all else in the original" {
            if (comptime !@hasDecl(objc, "length")) return error.SkipZigTest; // KW_V29_JIT_OBJC=0
            const compiled = @import("src/a64/jit/emit.zig").objc; // zig loads an @import of a missing file even here
            compiled.emitted = @splat(0);
            for (cases()) |case| if (compiled.rc or case.at == 0x40) for ([_]u64{ 1000, 30 }) |budget| {
                errdefer std.debug.print("{s}, budget {d}\n", .{ case.name, budget });
                var p = try v27.Pair.init(4 << 20);
                defer p.deinit();
                v27.objcCode(&p, 20);
                const home = v27.home + case.at;
                // First with hits, so that all is decoded, compiled and in the TLBs.
                for (0..20) |i| {
                    const w = if (i < 18) world(.{}) else case.world;
                    if (i == 18) {
                        try t.expect(v27.hot(p.m[0].cpu, home));
                        if (case.prot != 2 | 4) for (&p.m) |*m| m.map(v27.heap, m.paOf(v27.heap), case.prot);
                        // The original's blocks, if any, are from the first runs.
                        for ([_]u64{ v27.send_at, v27.retain_at, v27.release_at }) |at| try t.expect(original(&p.m[0], at) == null or !jc.enabled);
                    }
                    w.put(&p, 20);
                    p.go(if (i < 4) v27.home + 0x40 else home); // that one loads from the pages first
                    while (try p.run(if (i < 18) 1000 else budget) == mach.EV_BUDGET) {}
                }
                if (!jc.enabled or budget != 1000) continue;
                const at: []const u64 = if (case.at == 0x40) &.{v27.send_at} else if (case.at == 20) &.{v27.release_at} else &.{ v27.retain_at, v27.release_at };
                var slow = false;
                for (at) |x| slow = slow or original(&p.m[0], x) != null;
                try t.expectEqual(!case.fast, slow);
            };
            if (jc.enabled) for (compiled.emitted[1..if (compiled.rc) 4 else 2]) |n| try t.expect(n != 0);
        }
        fn original(m: *Machine, at: u64) ?*kwemu.Block {
            return v27.blockAt(m.cpu, v27.leaf + at);
        }

        test "a64 jit: v29 an authenticated jump to the IMP is not the marked objc_msgSend" {
            var p = try v27.Pair.init(4 << 20);
            defer p.deinit();
            v27.objcCode(&p, 20);
            p.put(v27.leaf + v27.send_at + 4 * 20, &.{0xd71f_0a2a}); // braa x17, x10
            for (0..3) |_| {
                (World.usual()).put(&p, 20);
                p.go(v27.home + 0x40);
                while (try p.run(1000) == mach.EV_BUDGET) {}
            }
        }

        test "a64 jit: v29 a retain inside an exclusive pair breaks it if it is of the same object" {
            var p = try v27.Pair.init(4 << 20);
            defer p.deinit();
            v27.objcCode(&p, 20);
            for ([_]u32{ 20, 27 }) |xn| {
                const home = v27.home + 0x10 * @as(u64, xn);
                p.put(home, &.{
                    0xc85f_7c1a | xn << 5, // ldxr x26, [xN]
                    v27.bl(home + 4, v27.leaf + v27.retain_at),
                    0xc81c_7c1a | xn << 5, // stxr w28, x26, [xN]
                    svc,
                });
                for (0..20) |_| {
                    (World.usual()).put(&p, 20);
                    p.go(home);
                    try t.expectEqual(mach.EV_SYSCALL, try p.run(1000));
                    // Without atomics (one CPU) a store of this CPU leaves the monitor open.
                    try t.expectEqual(@intFromBool(xn == 20 and c.smp), p.m[0].regs.x[28]);
                }
            }
        }

        test "a64 jit: v29 a region counts what the originals of its messages retire" {
            // Three sites on a page each: a hit, a hit in the third bucket, and one the
            // compiled code leaves to the original, which is a member of the region.
            var p = try v27.Pair.init(4 << 20);
            defer p.deinit();
            v27.objcCode(&p, 20);
            const sites = 0x70000;
            const objs = v27.heap + 0x1800;
            for (0..3) |k| {
                const at = sites + 4096 * k;
                const back = sites + 4096 * ((k + 1) % 3);
                p.code(at, &.{
                    A.ldrx(0, 21, @intCast(k)),
                    A.ldrx(1, 22, @intCast(k)),
                    v27.bl(at + 8, v27.leaf + v27.send_at),
                    A.subsi(5, 5, 1),
                    A.cbz(5, 2),
                    v27.b(at + 20, back),
                    svc,
                });
            }
            const sels = [3]u64{ sel ^ 3, sel, sel ^ 6 };
            var w = cached(0, null);
            w.buckets[3] = sels[0];
            w.buckets[7] = sels[2];
            w.put(&p, 20);
            for (&p.m) |*m| {
                World.words(m, objs, &([_]u64{w.obj} ** 3 ++ sels));
                m.regs.x[21] = objs;
                m.regs.x[22] = objs + 24;
                if (jc.enabled) m.cpu.priv.jit.grow_threshold = 1;
            }
            for ([_]u64{ 3000, 2999, 100 }) |passes| {
                for (&p.m) |*m| m.regs.x[5] = passes;
                p.go(sites);
                var budget: u64 = 1;
                while (try p.run(budget) == mach.EV_BUDGET) budget = budget * 7 % 5003 + 1;
            }
        }

        // ---- floating point --------------------------------------------------------------

        /// Loads, scalar arithmetic and stores, between special values (vec.specialFp),
        /// with FPSR.IXC set, clear or read, and now and then another FPCR.
        fn genScalar(r: std.Random, out: []u32, pc: u64) usize {
            _ = pc;
            const dbl = r.uintLessThan(u32, 2);
            const ftype = dbl << 22;
            const d = r.uintLessThan(u32, 6);
            const n = r.uintLessThan(u32, 6);
            const m = r.uintLessThan(u32, 6);
            const base = kt.base(r) << 5;
            const x9 = 9;
            const sizes = (2 + dbl) << 30;
            switch (r.uintLessThan(u32, 16)) {
                0, 1, 2 => {
                    vec.specialFp(r, out, dbl == 1);
                    out[2] = if (dbl == 1) 0x9e67_0000 | x9 << 5 | d else 0x1e27_0000 | x9 << 5 | d; // fmov
                    return 3;
                },
                3 => out[0] = 0x3d40_0000 | sizes | r.uintLessThan(u32, 64) << 10 | base | d, // ldr s/d, [x, #imm]
                4 => out[0] = 0x3d00_0000 | sizes | r.uintLessThan(u32, 64) << 10 | base | d, // str
                5 => out[0] = 0x3c00_0400 | sizes | r.uintLessThan(u32, 2) << 22 | r.uintLessThan(u32, 512) << 12 | r.uintLessThan(u32, 2) << 11 | base | d, // post, pre
                6 => out[0] = 0x3c20_6800 | sizes | r.uintLessThan(u32, 2) << 22 | r.uintLessThan(u32, 31) << 16 | base | d, // register offset
                7, 8, 9 => out[0] = 0x1e20_0800 | ftype | m << 16 | ([_]u32{ 0, 1, 2, 3, 8 })[r.uintLessThan(usize, 5)] << 12 | n << 5 | d,
                10, 11 => out[0] = 0x1f00_0000 | ftype | r.uintLessThan(u32, 2) << 21 | m << 16 | r.uintLessThan(u32, 2) << 15 | r.uintLessThan(u32, 6) << 10 | n << 5 | d, // FMADD
                12 => out[0] = 0x1e21_c000 | ftype | n << 5 | d, // FSQRT
                13 => { // FCMP{E} (register, zero), FCCMP{E}; its flags into a register
                    out[0] = if (r.boolean())
                        0x1e20_2000 | ftype | m << 16 | n << 5 | r.uintLessThan(u32, 4) << 3
                    else
                        0x1e20_0400 | ftype | m << 16 | r.uintLessThan(u32, 16) << 12 | n << 5 | r.uintLessThan(u32, 32);
                    out[1] = 0xd53b_4200 | kt.dst(r);
                    return 2;
                },
                14 => {
                    out[0] = 0xd280_0000 | @as(u32, if (r.uintLessThan(u32, 3) == 0) 0 else 0x10) << 5 | x9;
                    out[1] = 0xd53b_4420 | kt.dst(r); // mrs xD, fpsr
                    out[2] = 0xd51b_4420 | x9; // msr fpsr, x9
                    return 3;
                },
                else => {
                    const fpcr: u32 = if (r.uintLessThan(u32, 4) != 0) 0 else ([_]u32{ 1 << 8, 1 << 9, 1 << 6, 3 << 6 })[r.uintLessThan(usize, 4)];
                    out[0] = 0xd2a0_0000 | fpcr << 5 | x9;
                    out[1] = 0xd51b_4400 | x9; // msr fpcr, x9
                    return 2;
                },
            }
            return 1;
        }
        test "a64 jit: v29 scalar loads, arithmetic, compares and stores match the reference" {
            for (0..4) |seed| {
                try kt.kind(.generic, genScalar, .{ .seed = seed, .rounds = 250, .words = 48, .warm_tlb = seed != 0 });
                try kt.kind(.ldr_v, genScalar, .{ .seed = 10 + seed, .rounds = 250, .words = 48, .warm_tlb = true });
                try kt.kind(.str64_i, genScalar, .{ .seed = 20 + seed, .rounds = 250, .words = 48, .warm_tlb = true });
            }
        }

        fn genDot(r: std.Random, out: []u32, pc: u64) usize {
            _ = pc;
            const rr = r.uintLessThan(u32, 32) << 16 | r.uintLessThan(u32, 32) << 5 | r.uintLessThan(u32, 32);
            const qu = r.uintLessThan(u32, 4) << 29;
            out[0] = if (r.boolean()) 0x0e80_9400 | qu | rr else 0x0f80_e000 | qu | r.uintLessThan(u32, 2) << 21 | r.uintLessThan(u32, 2) << 11 | rr;
            return 1;
        }
        test "a64 jit: v29 SDOT and UDOT, compiled and interpreted" {
            if (comptime !@hasField(c.Feature, "dotprod")) return error.SkipZigTest; // KW_V29_FP_V128=0
            try kt.kind(.generic, genDot, .{ .rounds = 300, .words = 48 });
            var rng = std.Random.DefaultPrng.init(0xd07);
            const r = rng.random();
            var m = try Machine.init(t.allocator);
            defer m.deinit();
            for (0..400) |_| {
                var word: [1]u32 = undefined;
                _ = genDot(r, &word, 0);
                const w = word[0];
                for (&m.regs.v) |*v| v.* = r.int(u128);
                m.code(0x10000, &.{ w, svc });
                m.cpu.resetCache();
                const before = m.regs.v;
                try t.expectEqual(mach.EV_SYSCALL, m.run(9));
                const by: ?usize = if (w >> 24 & 1 == 0) null else (w >> 21 & 1) | (w >> 10 & 2);
                for (@as([4]u32, @bitCast(m.regs.v[w & 31])), 0..) |x, e| {
                    const lane = dotLane(@bitCast(before[w & 31]), @bitCast(before[w >> 5 & 31]), @bitCast(before[w >> 16 & 31]), w >> 29 & 1 == 0, e, by);
                    try t.expectEqual(if (e < 2 or w >> 30 & 1 != 0) lane else 0, x);
                }
            }
            // ID_AA64ISAR0_EL1.DP follows the feature; without it the words are not allocated.
            m.code(0x11000, &.{ 0xd538_0600, 0x4e82_9420, 0x4f82_e020, svc });
            m.regs.pc = 0x11000;
            try t.expectEqual(mach.EV_SYSCALL, m.run(9));
            try t.expectEqual(1, m.regs.x[0] >> 44 & 15);
            _ = run.setIsa(m.cpu, ~c.featureBit(.dotprod));
            for ([_]u64{ 0x11000, 0x11008 }) |at| {
                m.regs.pc = at;
                try t.expectEqual(mach.EV_ILLEGAL, m.run(9));
            }
            try t.expectEqual(0, m.regs.x[0] >> 44 & 15);
        }

        fn genLanes(r: std.Random, out: []u32, pc: u64) usize {
            _ = pc;
            const vt = r.uintLessThan(u32, 32);
            if (r.uintLessThan(u32, 3) == 0) { // FCVTL{2} .4s, FCVT s/d <- h of whatever is there
                const n = r.uintLessThan(u32, 32) << 5;
                out[0] = ([_]u32{ 0x0e21_7800, 0x4e21_7800, 0x1ee2_4000, 0x1ee2_c000 })[r.uintLessThan(usize, 4)] | n | vt;
                return 1;
            }
            // LD1-4, ST1-4 of one lane, LD1R-LD4R (some encodings unallocated)
            out[0] = 0x0d00_0000 | r.uintLessThan(u32, 2) << 30 | r.uintLessThan(u32, 4) << 21 | r.uintLessThan(u32, 8) << 13 |
                r.uintLessThan(u32, 8) << 10 | kt.base(r) << 5 | vt;
            if (r.boolean()) out[0] |= 1 << 23 | r.uintLessThan(u32, 32) << 16;
            if (r.uintLessThan(u32, 8) == 0) out[0] = 0xd503_201f;
            return 1;
        }
        test "a64 jit: v29 structures of one lane, replicated ones, and halves to singles" {
            for (0..3) |seed| try kt.kind(.generic, genLanes, .{ .seed = seed, .rounds = 400, .words = 6, .warm_tlb = true });
        }

        /// `words` in a loop of 2000 passes, on the tier; the same registers as the reference.
        fn loop(m: *Machine, words: []const u32, v: []const f64, fpsr: u32) !void {
            var ref = try Machine.init(t.allocator);
            defer ref.deinit();
            var code: [16]u32 = undefined;
            @memcpy(code[0..words.len], words);
            code[words.len..][0..3].* = .{ A.subsi(5, 5, 1), A.cbnz(5, -@as(i32, @intCast(words.len + 1))), svc };
            for ([_]*Machine{ m, &ref }) |x| {
                x.code(0x10000, code[0 .. words.len + 3]);
                for (v, 0..) |f, i| x.regs.v[i] = @as(u128, @as(u64, @bitCast(f))) * (1 << 64 | 1);
                x.regs.x[5] = 2000;
                x.regs.fpsr = fpsr;
                x.regs.pc = 0x10000;
            }
            try t.expectEqual(mach.EV_SYSCALL, m.run(100_000));
            try t.expectEqual(mach.EV_SYSCALL, ref.runRef(100_000));
            try t.expectEqualSlices(u8, std.mem.asBytes(&ref.regs), std.mem.asBytes(&m.regs));
        }
        test "a64 jit: v29 a NaN or an exact result costs a compiled loop no more than its own op" {
            if (!jc.enabled or !jc.simd_ok or comptime !@hasDecl(opexec, "fp_calls")) return error.SkipZigTest;
            const nan = std.math.nan(f64);
            const Kind = enum { none, some, every };
            for ([_]struct { words: []const u32, v: []const f64, fpsr: u32, calls: Kind, fma: bool = false }{
                // fcmp d0, d1; fcmpe d0, #0.0; fccmp d1, d0, #0, al: unordered, in line
                .{ .words = &.{ 0x1e61_2000, 0x1e60_2018, 0x1e60_e420 }, .v = &.{ nan, 1 }, .fpsr = 0, .calls = .none },
                // fadd d2, d0, d1 is a NaN: only that op calls, fadd d3, d1, d1 and the loop run on
                .{ .words = &.{ 0x1e61_2802, 0x1e61_2823 }, .v = &.{ nan, 1 }, .fpsr = c.FPSR_IXC, .calls = .every },
                // Exact with IXC clear: fmadd d2, d0, d1, d3; fmla v4.2d, v0.2d, v1.d[0]
                .{ .words = &.{ 0x1f41_0c02, 0x4fc1_1004 }, .v = &.{ 2.5, 320, 0, 44, 7 }, .fpsr = 0, .calls = .none, .fma = true },
                // The first inexact one sets it: fmadd d2, d0, d1, d3
                .{ .words = &.{0x1f41_0c02}, .v = &.{ 0.1, 0.3, 0, 7 }, .fpsr = 0, .calls = .some, .fma = true },
            }) |x| {
                if (x.fma and !jc.fma_ok) continue;
                var m = try Machine.init(t.allocator);
                defer m.deinit();
                opexec.fp_calls = 0;
                try loop(&m, x.words, x.v, x.fpsr);
                try t.expect(m.cpu.priv.jit.handbacks < 4);
                const n = opexec.fp_calls;
                try t.expect(switch (x.calls) {
                    .none => n == 0,
                    .some => n > 0 and n < 4,
                    .every => n > 1900 and n <= 2000,
                });
            }
        }
        test "a64 jit: v29 +-Inf and qNaN in FCVTL .4s,.4h, FMUL.2S and FADDP s0,v0.2s match reference with zero jitFp" {
            if (!jc.enabled or !jc.simd_ok or comptime !@hasDecl(opexec, "fp_calls")) return error.SkipZigTest;
            // IconServices loop: fcvtl v1.4s, v0.4h; fmul v2.2s, v1.2s, v3.2s; faddp s4, v2.2s
            const loop_words = [_]u32{ 0x0e21_7801, 0x2e23_dc22, 0x7e30_d844 };
            const InfCase = struct { v0: [4]u16, v3: [4]u32, fpcr: u32, fpsr: u32, expect_zero: bool };
            const inf_cases = [_]InfCase{
                // Pure +Inf / -Inf with IXC=0 and IXC=1 -> zero jitFp calls!
                .{ .v0 = .{ 0x7c00, 0xfc00, 0x3c00, 0x0000 }, .v3 = .{ 0x3f80_0000, 0xbf80_0000, 0, 0 }, .fpcr = 0, .fpsr = 0, .expect_zero = true },
                .{ .v0 = .{ 0x7c00, 0x3c00, 0x7c00, 0x0001 }, .v3 = .{ 0x4000_0000, 0x3e80_0000, 0, 0 }, .fpcr = 0, .fpsr = c.FPSR_IXC, .expect_zero = true },
                // Quiet NaNs with non-zero payloads and mixed signs -> bit-exact propagation, zero jitFp!
                .{ .v0 = .{ 0x7e15, 0xfe2a, 0x3c00, 0x7c00 }, .v3 = .{ 0x3f80_0000, 0x4000_0000, 0, 0 }, .fpcr = 0, .fpsr = 0, .expect_zero = true },
                .{ .v0 = .{ 0x3c00, 0x3c00, 0x0000, 0x0000 }, .v3 = .{ 0x7fc1_2345, 0xffc0_0001, 0, 0 }, .fpcr = 0, .fpsr = c.FPSR_IXC, .expect_zero = true },
                // Signaling NaN, 0*Inf, Inf-Inf, DN=1, AHP=1 -> must match reference (falls back to raise IOC / DN / AHP)!
                .{ .v0 = .{ 0x7c01, 0x3c00, 0x0000, 0x0000 }, .v3 = .{ 0x3f80_0000, 0x3f80_0000, 0, 0 }, .fpcr = 0, .fpsr = c.FPSR_IXC, .expect_zero = false },
                .{ .v0 = .{ 0x7c00, 0x3c00, 0x0000, 0x0000 }, .v3 = .{ 0x0000_0000, 0x3f80_0000, 0, 0 }, .fpcr = 0, .fpsr = c.FPSR_IXC, .expect_zero = false },
                .{ .v0 = .{ 0x7c00, 0xfc00, 0x0000, 0x0000 }, .v3 = .{ 0x3f80_0000, 0x3f80_0000, 0, 0 }, .fpcr = 0, .fpsr = c.FPSR_IXC, .expect_zero = false },
                .{ .v0 = .{ 0x7e15, 0x7c00, 0x0000, 0x0000 }, .v3 = .{ 0x3f80_0000, 0x3f80_0000, 0, 0 }, .fpcr = c.FPCR_DN, .fpsr = c.FPSR_IXC, .expect_zero = false },
                .{ .v0 = .{ 0x7c00, 0x7e15, 0x0000, 0x0000 }, .v3 = .{ 0x3f80_0000, 0x3f80_0000, 0, 0 }, .fpcr = c.FPCR_AHP, .fpsr = c.FPSR_IXC, .expect_zero = false },
            };
            for (inf_cases) |cs| {
                var m = try Machine.init(t.allocator);
                defer m.deinit();
                var ref = try Machine.init(t.allocator);
                defer ref.deinit();
                var code: [8]u32 = undefined;
                @memcpy(code[0..loop_words.len], &loop_words);
                code[loop_words.len..][0..3].* = .{ A.subsi(5, 5, 1), A.cbnz(5, -@as(i32, @intCast(loop_words.len + 1))), svc };
                for ([_]*Machine{ &m, &ref }) |x| {
                    x.code(0x10000, code[0 .. loop_words.len + 3]);
                    x.regs.v[0] = @as(u64, @bitCast(cs.v0));
                    x.regs.v[3] = @bitCast(cs.v3);
                    x.regs.x[5] = 2000;
                    x.regs.fpcr = cs.fpcr;
                    x.regs.fpsr = cs.fpsr;
                    x.regs.pc = 0x10000;
                }
                opexec.fp_calls = 0;
                try t.expectEqual(mach.EV_SYSCALL, m.run(100_000));
                try t.expectEqual(mach.EV_SYSCALL, ref.runRef(100_000));
                try t.expectEqualSlices(u8, std.mem.asBytes(&ref.regs), std.mem.asBytes(&m.regs));
                if (cs.expect_zero) try t.expectEqual(@as(u64, 0), opexec.fp_calls);
            }
        }
    };
}
