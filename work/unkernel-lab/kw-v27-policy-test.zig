// SPDX-License-Identifier: GPL-2.0-only
// Run zig test kw-v27-policy-test.zig in the patched tree. zig build test
// additionally instantiates Integration with the actual wasm64 JIT.
const std = @import("std");
const t = std.testing;
const policy = @import("src/emu/kwv27_policy.zig");

test "v27: the list of waiting regions follows frees of either region, and fills up" {
    var q = std.mem.zeroes(policy.Installs);
    // Pool entry 0 is a parent like any other.
    try t.expect(q.push(7, null) and q.push(8, 0) and q.push(9, 7));
    try t.expect(q.has(0) and q.has(7) and q.has(8) and q.has(9) and !q.has(1));
    q.forget(7); // no entry of its own any more, and 9 replaces nothing
    try t.expect(!q.has(7) and q.has(9));
    try t.expectEqual(2, q.n);
    q.forget(0);
    try t.expect(!q.has(0) and q.has(8));
    q.forget(8);
    q.forget(9);
    try t.expectEqual(0, q.n);
    for (0..q.at.len) |i| try t.expect(q.push(i, i + 1000));
    try t.expect(!q.push(4000, null) and !q.has(4000));
    q.forget(q.at.len - 1);
    try t.expect(q.push(4000, null) and q.has(4000));
}

/// The host of every JIT test (jitcore.zig, `install_host`). It compiles in
/// the call unless a test says otherwise. A module it takes for later goes
/// into the table when the test says so, in any order, or never.
pub const Host = struct {
    const Job = struct { len: usize, slot: u32, flags: u32 };
    var bytes: [12][65024]u8 = undefined;
    var jobs: [12]?Job = @splat(null);
    /// Table slots that hold a module.
    var installed: std.StaticBitSet(1 << 16) = .initEmpty();
    var mode: enum { now, later, refuse } = .now;

    extern "unkernel" fn kw_host_jit_compile(ptr: [*]const u8, len: usize, slot: u32, flags: u32) i32;
    extern "unkernel" fn kw_host_jit_free(slot: u32) void;

    pub fn submit(ptr: [*]const u8, len: usize, slot: u32, flags: u32) i32 {
        switch (mode) {
            .now => return add(ptr, len, slot, flags),
            .refuse => return -1,
            .later => for (&jobs, &bytes) |*j, *to| {
                if (j.* != null) continue;
                @memcpy(to[0..len], ptr[0..len]);
                j.* = .{ .len = len, .slot = slot, .flags = flags };
                return 0;
            },
        }
        return -1; // as many in flight as it takes
    }

    fn add(ptr: [*]const u8, len: usize, slot: u32, flags: u32) i32 {
        const r = kw_host_jit_compile(ptr, len, slot, flags);
        if (r >= 0) installed.set(slot);
        return r;
    }

    /// The event loop ran, and module k was ready.
    fn install(k: usize) !void {
        const j = jobs[k] orelse return error.NoJob;
        jobs[k] = null;
        try t.expectEqual(0, add(&bytes[k], j.len, j.slot, j.flags));
    }

    /// As adapter.mjs: what is still under way for the slot is dropped.
    pub fn release(slot: u32) void {
        for (&jobs) |*job| if (job.*) |j| {
            if (j.slot == slot) job.* = null;
        };
        if (!installed.isSet(slot)) return;
        installed.unset(slot);
        kw_host_jit_free(slot);
    }

    fn waiting() usize {
        var n: usize = 0;
        for (jobs) |j| n += @intFromBool(j != null);
        return n;
    }
};

pub fn Integration(comptime mach: type, comptime tier: type, comptime kwemu: type, comptime jc: type) type {
    return struct {
        const Machine = mach.Machine;
        const Block = kwemu.Block;
        const svc = mach.svc0;
        const nop: u32 = 0xd503201f;
        const base = 0x40000;
        const high = 262144; // compile threshold
        const no_stub = std.math.maxInt(u32);

        fn movz(rd: u32, v: u64) u32 {
            return 0xd2800000 | @as(u32, @intCast(v)) << 5 | rd;
        }
        fn addi(rd: u64, v: u32) u32 {
            return 0x91000000 | v << 10 | @as(u32, @intCast(rd)) * 0x21;
        }
        fn b(from: u64, to: u64) u32 {
            return 0x14000000 | (@as(u32, @truncate((to -% from) >> 2)) & 0x3ffffff);
        }
        /// n blocks, one every `gap` words: number k sets x0 to k + 1. With
        /// gap 2 each falls through into the next.
        fn numbered(comptime n: usize, comptime gap: usize) [n * gap]u32 {
            var words: [n * gap]u32 = @splat(0);
            for (0..n) |k| words[k * gap ..][0..2].* = .{ movz(0, k + 1), svc };
            return words;
        }
        const three = numbered(3, 4);

        /// A kernel that polls, and a host that compiles in the call.
        fn init(pc: u64, words: []const u32) !Machine {
            var m = try Machine.init(t.allocator);
            m.code(pc, words);
            m.cpu.priv.jit.threshold = high;
            m.cpu.priv.jit.last_stub = no_stub;
            jc.poll(m.cpu);
            return m;
        }
        fn done(m: *Machine) void {
            m.deinit();
            jc.clearGlobalCompiled();
            Host.mode = .now;
        }
        /// kw-v27-leaf.py puts code of another page into the block that goes on
        /// there: not in tests about two blocks.
        fn leaves(on: bool) void {
            if (@hasDecl(tier, "leaf_test")) tier.leaf_test = if (on) tier.leaf_max else 0;
        }
        fn at(m: *Machine, pc: u64) !*Block {
            return m.cpu.lookupIn(tier.Blocks, pc);
        }
        /// The block at pc, compiled by its next pass.
        fn hot(m: *Machine, pc: u64) !*Block {
            const x = try at(m, pc);
            x.jx = .{ .st = 1 };
            return x;
        }
        fn runAt(m: *Machine, pc: u64, want: u64) !void {
            m.regs.pc = pc;
            try t.expectEqual(mach.EV_SYSCALL, m.run(1000));
            try t.expectEqual(want, m.regs.x[0]);
        }
        /// Four blocks that share a set of the block table: number k sets x0
        /// to k + 1.
        fn sharing(m: *Machine) ![4]u64 {
            var pcs: [4]u64 = undefined;
            for (&pcs, 0..) |*pc, k| {
                pc.* = (0x100000 ^ (k << 2)) + k * 0x20000;
                try t.expectEqual(kwemu.blockSet(pcs[0]), kwemu.blockSet(pc.*));
                var words: [8]u32 = @splat(nop);
                words[k..][0..2].* = .{ movz(0, k + 1), svc };
                m.code(pc.* & ~@as(u64, 4095), &words);
            }
            return pcs;
        }
        /// A store into code, and the flush of its page.
        fn patch(m: *Machine, pc: u64, word: u32) void {
            std.mem.writeInt(u32, m.at(pc)[0..4], word, .little);
            m.cpu.flushAll();
        }
        /// Pool entries in use are the home of a block, or wait for their
        /// code, and nothing leaks.
        fn check(m: *Machine) !void {
            const st = &m.cpu.priv.jit;
            var used: u32 = 0;
            for (st.owner, 0..) |o, i| {
                const waits = policy.track and st.installs.has(i);
                if (o == 0) {
                    try t.expect(!waits);
                    continue;
                }
                used += 1;
                const home = for (st.members[i]) |x| {
                    if (x != 0 and jc.slotOf(&m.cpu.priv.blocks[x - 1]) == i + 1) break true;
                } else false;
                try t.expect(home or waits);
                if (policy.safe_grow and st.installs.polled and home) try t.expect(jc.slotInstalled(i));
            }
            try t.expectEqual(used, st.live_slots);
        }
        fn same(m: *Machine, ref: *Machine) !void {
            try t.expectEqual(ref.cpu.icount, m.cpu.icount);
            try t.expect(std.mem.eql(u8, std.mem.asBytes(&ref.regs), std.mem.asBytes(&m.regs)));
        }

        test "a64 jit v27: a region of 15 blocks runs on until a poll finds the grown one, and kw_run looks for nothing" {
            if (!policy.safe_grow) return error.SkipZigTest;
            var m = try init(base, &numbered(16, 2));
            defer done(&m);
            const st = &m.cpu.priv.jit;
            // With chaining a region of several blocks only grows to replace
            // stale code: compile all 16, and decode the first again.
            st.region_max = if (st.chain) 17 else 16;
            for (@intFromBool(!st.chain)..16) |k| _ = try hot(&m, base + 8 * k);
            try runAt(&m, base + 8, 2);
            const first = try at(&m, base);
            const old = try at(&m, base + 8);
            const i = jc.slotOf(old) - 1;
            if (st.chain) jc.drop(m.cpu, first);
            first.jx = .{ .st = 1 };
            try t.expectEqual(1, st.live_slots);
            // The clock would evict this very region.
            st.hand = @intCast(i);
            for (1..16) |k| (try at(&m, base + 8 * k)).jx.st &= ~@as(u32, 1 << 30);
            const gen = st.slot_gen[i];

            Host.mode = .later;
            try runAt(&m, base, 1);
            try t.expectEqual(2, st.live_slots);
            try t.expectEqual(1, st.installs.n);
            // Nobody waits for it, and the host knows (flags bit 1).
            try t.expectEqual(3, Host.jobs[0].?.flags & 3);
            const compiles = st.compiles;
            for (0..2) |ready| {
                for (0..50) |_| for (0..16) |k| try runAt(&m, base + 8 * k, k + 1);
                for (1..16) |k| try t.expectEqual(i + 1, jc.slotOf(try at(&m, base + 8 * k)));
                try t.expectEqual(0, jc.slotOf(first));
                try t.expectEqual(gen, st.slot_gen[i]); // chain entries to it stay
                try t.expectEqual(1, st.installs.n);
                try check(&m);
                // The code is there: only a poll uses it.
                if (ready == 0) try Host.install(0);
            }
            try t.expectEqual(compiles, st.compiles);
            jc.poll(m.cpu);
            const j = jc.slotOf(first) - 1;
            try t.expect(i != j and !jc.slotInstalled(i) and jc.slotInstalled(j));
            try t.expect(st.slot_gen[i] != gen);
            for (0..16) |k| {
                const x = try at(&m, base + 8 * k);
                try t.expectEqual(j + 1, jc.slotOf(x));
                try t.expectEqual(k, jc.memberOf(x));
                try t.expectEqual(x.op, st.member_op[j][k]);
                try runAt(&m, x.pc, k + 1);
            }
            try t.expectEqual(1, st.live_slots);
            try t.expectEqual(1, st.grows);
            try t.expectEqual(0, st.handbacks);
            try t.expectEqual(no_stub, st.last_stub);
            try check(&m);
        }

        test "a64 jit v27: installs out of order, one lost for good and one refused leave every parent running" {
            if (!policy.safe_grow) return error.SkipZigTest;
            var m = try init(base, &three);
            defer done(&m);
            const st = &m.cpu.priv.jit;
            var parent: [4]u32 = undefined;
            for (&parent, 0..) |*p, k| {
                const pc = base + k * 4096;
                if (k != 0) m.code(pc, &three);
                const a = try hot(&m, pc);
                try runAt(&m, pc, 1);
                p.* = jc.slotOf(a);
            }
            for (0..4) |k| {
                Host.mode = if (k == 3) .refuse else .later;
                _ = try hot(&m, base + k * 4096 + 16);
                try runAt(&m, base + k * 4096 + 16, 2);
            }
            const everyRuns = struct {
                fn f(x: *Machine, homes: [4]bool, parents: [4]u32) !void {
                    for (homes, parents, 0..) |new, p, k| {
                        const pc = base + k * 4096;
                        try runAt(x, pc, 1);
                        try runAt(x, pc + 16, 2);
                        const a = jc.slotOf(try at(x, pc));
                        const c = jc.slotOf(try at(x, pc + 16));
                        try t.expectEqual(if (new) a else 0, c);
                        try t.expect(a != 0 and new == (a != p));
                    }
                    try t.expectEqual(0, x.cpu.priv.jit.handbacks);
                    try check(x);
                }
            }.f;
            // Refused at once: closed as it is, and the block may try again.
            try t.expectEqual(1, st.fails);
            try t.expectEqual(0, st.grow_mult[parent[3] - 1]);
            try t.expectEqual(high, (try at(&m, base + 3 * 4096 + 16)).jx.st);
            try t.expectEqual(3, st.installs.n);
            try everyRuns(&m, @splat(false), parent);
            try Host.install(2);
            jc.poll(m.cpu);
            try everyRuns(&m, .{ false, false, true, false }, parent);
            try Host.install(0);
            jc.poll(m.cpu);
            try everyRuns(&m, .{ true, false, true, false }, parent);
            try t.expectEqual(1, st.installs.n);
            // A third block of a page whose region waits takes nothing along.
            Host.mode = .later;
            _ = try hot(&m, base + 4096 + 32);
            try runAt(&m, base + 4096 + 32, 3);
            const own = st.installs.at[1];
            try t.expect(own.parent == 0 and st.members[own.child][1] == 0);
            // It keeps nothing running, unlike the one before.
            try t.expectEqual(1, Host.jobs[0].?.flags & 3);
            try t.expectEqual(3, Host.jobs[1].?.flags & 3);
            // The host reports no failure of what it has taken.
            for (0..4097) |_| jc.poll(m.cpu);
            try t.expectEqual(0, st.installs.n);
            try t.expectEqual(0, Host.waiting());
            try t.expectEqual(3, st.fails);
            try t.expectEqual(4, st.live_slots);
            // The blocks that waited for it count again.
            for ([_]u64{ 16, 32 }) |o| try t.expectEqual(high, (try at(&m, base + 4096 + o)).jx.st);
            try everyRuns(&m, .{ true, false, true, false }, parent);
            // Both get a region of their own next to the closed one.
            Host.mode = .now;
            for ([_]u64{ 1, 3 }) |k| {
                const c = try hot(&m, base + k * 4096 + 16);
                try runAt(&m, c.pc, 2);
                try t.expect(jc.slotOf(c) != 0 and jc.slotOf(c) != parent[k]);
                try t.expectEqual(parent[k], jc.slotOf(try at(&m, base + k * 4096)));
            }
            try t.expectEqual(no_stub, st.last_stub);
            try check(&m);
        }

        test "a64 jit v27: stores into code, evictions, resets and a full pool while a grown region waits" {
            if (!policy.safe_grow) return error.SkipZigTest;
            const Case = enum { parent, child, both, evict, ring, reset, full };
            for (std.enums.values(Case)) |case| {
                var m = try init(base, &three);
                defer done(&m);
                const st = &m.cpu.priv.jit;
                const pcs = [_]u64{ base, base + 16 };
                const a = try hot(&m, pcs[0]);
                try runAt(&m, pcs[0], 1);
                const i = jc.slotOf(a) - 1;
                const c = try hot(&m, pcs[1]);
                if (case == .full) st.live_slots = jc.npool - 256;
                Host.mode = .later;
                try runAt(&m, pcs[1], 2);
                if (case == .full) st.live_slots -= jc.npool - 257; // the parent went
                var want = [_]u64{ 1, 2 };
                for (&want, pcs, 0..) |*w, pc, k| {
                    if (case != .both and case != ([_]Case{ .parent, .child })[k]) continue;
                    w.* += 6;
                    patch(&m, pc, movz(0, w.*));
                }
                if (case == .evict) jc.evict(m.cpu, a);
                if (case == .ring) for ([_]*Block{ a, c }) |x| {
                    jc.evict(m.cpu, x); // as `tenMakeRoom` drops its ops
                    x.op = kwemu.op_gone;
                    x.tgen = std.math.maxInt(u64);
                };
                if (case == .reset) m.cpu.resetCache();
                for (want, pcs) |w, pc| try runAt(&m, pc, w);
                // Only its own block's store, eviction or reset, or the full
                // pool, takes the parent's code away.
                try t.expectEqual(if (case == .child) i + 1 else 0, jc.slotOf(a));
                // Nobody wants a region that lost all its blocks.
                const gone = case == .both or case == .ring or case == .reset;
                try t.expectEqual(@intFromBool(!gone), Host.waiting());
                try t.expectEqual(@intFromBool(!gone), st.installs.n);
                try check(&m);
                if (gone) continue;
                try Host.install(0);
                jc.poll(m.cpu);
                try t.expectEqual(0, st.installs.n);
                // The members that are still what was compiled moved in; an
                // evicted one was not decoded anew, so it has as well.
                try t.expectEqual(case != .parent, jc.slotOf(a) != 0);
                try t.expectEqual(case != .child, jc.slotOf(c) != 0);
                try t.expect(!jc.slotInstalled(i));
                try t.expectEqual(1, st.live_slots);
                for (want, pcs) |w, pc| try runAt(&m, pc, w);
                try t.expectEqual(0, st.handbacks);
                try t.expectEqual(no_stub, st.last_stub);
                try check(&m);
            }
        }

        test "a64 jit v27: a block that waits for its code keeps its place in the block table" {
            if (!policy.safe_grow) return error.SkipZigTest;
            var m = try init(base, &.{});
            defer done(&m);
            const pcs = try sharing(&m);
            const x = try hot(&m, pcs[0]);
            Host.mode = .later;
            try runAt(&m, pcs[0], 1);
            for (0..30) |k| try runAt(&m, pcs[1 + k % 3], 2 + k % 3);
            try t.expectEqual(pcs[0], x.pc);
            try Host.install(0);
            jc.poll(m.cpu);
            try t.expect(jc.slotOf(x) != 0);
            try runAt(&m, pcs[0], 1);
        }

        test "a64 jit v27: growth along a hot exit that cannot upgrade the module in place" {
            if (!policy.safe_grow) return error.SkipZigTest;
            leaves(false);
            defer leaves(true);
            // Below `base`: in the grown region every block has another number.
            const far = base - 0x8000;
            const Both = struct {
                fn run(ms: *[2]Machine, n: u64) !void {
                    try t.expectEqual(ms[1].runRef(n), ms[0].run(n));
                    try same(&ms[0], &ms[1]);
                }
            };
            for ([_]enum { whole, cut, refused }{ .whole, .cut, .refused }) |case| {
                var ms: [2]Machine = .{ try init(base, &.{}), try init(base, &.{}) };
                defer for (&ms) |*m| done(m);
                const m = &ms[0];
                const st = &m.cpu.priv.jit;
                // Three blocks of a page go on to a fourth on another page,
                // which goes back to the first.
                var words: [12]u32 = @splat(0);
                for (0..3) |k| words[4 * k ..][0..2].* = .{ addi(2 * k, 1), b(base + 16 * k + 4, far) };
                for (&ms) |*x| {
                    x.code(far, &.{ addi(1, 2), b(far + 4, base) });
                    x.code(base, &words);
                }
                var x: [3]*Block = undefined;
                for (&x, 0..) |*y, k| y.* = try hot(m, base + 16 * k);
                st.grow_threshold = std.math.maxInt(u32);
                try Both.run(&ms, 2);
                const d = try hot(m, far);
                try Both.run(&ms, 2);
                for (x) |y| try t.expect(jc.slotOf(y) != 0 and jc.slotOf(y) == jc.slotOf(x[0]));
                try t.expect(jc.slotOf(d) != 0 and jc.slotOf(d) != jc.slotOf(x[0]));
                const i = jc.slotOf(x[0]) - 1;
                const far_i = jc.slotOf(d) - 1;
                st.page[far_i] |= 1 << 63; // closed: only the other one grows
                st.grow_mult[far_i] = 0;
                // The second block is another one now, so the module would
                // have to change under the others.
                for (&ms) |*y| patch(y, base + 16, addi(2, 3));
                try t.expectEqual(0, jc.slotOf(try at(m, base + 16)));
                st.grow_threshold = 2;
                Host.mode = if (case == .refused) .refuse else .later;
                for (0..2) |ready| {
                    try Both.run(&ms, 20000);
                    try t.expectEqual(i + 1, jc.slotOf(x[0]));
                    try t.expectEqual(@intFromBool(case != .refused), st.installs.n);
                    try check(m);
                    if (case == .refused) {
                        try t.expectEqual(0, st.grow_mult[i]); // closed
                        try t.expectEqual(1, st.fails);
                    } else if (ready == 0) {
                        // A region that does not fit the buffer goes without
                        // some: they stay in the old one.
                        if (case == .cut) st.members[st.installs.at[0].child][3] = 0;
                        try Host.install(0);
                    }
                }
                jc.poll(m.cpu);
                if (case != .refused) {
                    try t.expectEqual(1, st.exit_grows);
                    try t.expectEqual(case == .cut, jc.slotInstalled(i));
                    try t.expect(jc.slotOf(x[0]) != 0 and jc.slotOf(x[0]) != i + 1);
                    try t.expectEqual(jc.slotOf(x[0]), jc.slotOf(x[1]));
                    try t.expectEqual(if (case == .cut) i + 1 else jc.slotOf(x[0]), jc.slotOf(x[2]));
                    try t.expectEqual(far_i + 1, jc.slotOf(d)); // a guest in the new one
                }
                // First as the closed region goes on to the one that moved.
                for ([_]u64{ far, base, base + 16, base + 32 }) |pc| {
                    for (&ms) |*y| y.regs.pc = pc;
                    try Both.run(&ms, 20001);
                }
                try t.expectEqual(0, st.handbacks);
                try t.expectEqual(no_stub, st.last_stub);
                try check(m);
            }
        }

        test "a64 jit v27: without polls, or with the list full, growth is v26's" {
            if (!policy.safe_grow) return error.SkipZigTest;
            for ([_]bool{ false, true }) |polled| {
                var m = try init(base, &three);
                defer done(&m);
                const st = &m.cpu.priv.jit;
                const a = try hot(&m, base);
                try runAt(&m, base, 1);
                const i = jc.slotOf(a) - 1;
                const c = try hot(&m, base + 16);
                st.installs.polled = polled;
                if (polled) while (st.installs.push(jc.npool - 1, null)) {};
                Host.mode = .later;
                try runAt(&m, c.pc, 2); // enters the stub
                try t.expect(!jc.slotInstalled(i) and jc.slotOf(a) == jc.slotOf(c));
                try runAt(&m, base, 1);
                try t.expectEqual(2, st.handbacks);
                try t.expectEqual(1, st.live_slots);
                try Host.install(0);
                st.installs.n = 0;
                for (0..9) |_| try runAt(&m, base, 1);
                try t.expectEqual(2, st.handbacks);
            }
        }

        /// 48 blocks of 6 instructions on 4 pages: each adds to a register,
        /// steps a random generator in x9 and goes on to one of two others.
        const Maze = struct {
            const n = 48;
            fn pcOf(k: u64) u64 {
                return base + (k & 3) * 4096 + (k >> 2) * 0x40;
            }
            fn load(m: *Machine, seed: u64) void {
                var prng = std.Random.DefaultPrng.init(seed);
                const r = prng.random();
                for (0..4) |p| m.code(base + p * 4096, &.{});
                for (0..n) |k| {
                    const pc = pcOf(k);
                    const one = pcOf(r.uintLessThan(u64, n));
                    const words = [_]u32{
                        addi(k & 7, 1),
                        0xca093529, // eor x9, x9, x9, lsl #13
                        0xca491d29, // eor x9, x9, x9, lsr #7
                        0xca094529, // eor x9, x9, x9, lsl #17
                        0x36000009 | r.uintLessThan(u32, 32) << 19 | (@as(u32, @truncate((one -% (pc + 16)) >> 2)) & 0x3fff) << 5, // tbz x9, #, one
                        b(pc + 20, pcOf(r.uintLessThan(u64, n))),
                    };
                    @memcpy(m.at(pc)[0..24], std.mem.sliceAsBytes(&words));
                }
                m.regs.pc = base;
                m.regs.x[9] = seed;
                m.cpu.flushAll();
            }
        };

        test "a64 jit v27: late, reordered, lost and refused installs run as the reference does, and nothing enters a stub" {
            const Case = struct { threshold: u32, grow: u32, members: u32, polls: bool = true };
            for ([_]Case{
                .{ .threshold = 64, .grow = 3, .members = 6 },
                .{ .threshold = 64, .grow = 1, .members = 32 },
                .{ .threshold = 16384, .grow = 2, .members = 16 },
                .{ .threshold = 64, .grow = 2, .members = 16, .polls = false },
            }, 1..) |case, seed| {
                var ms: [2]Machine = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
                defer for (&ms) |*m| done(m);
                const m = &ms[0];
                const st = &m.cpu.priv.jit;
                // Small rings: laps, and compiled blocks that lose their ops.
                m.cpu.priv.nursery = 1500;
                m.cpu.priv.ten_mask = 1023;
                m.cpu.resetCache();
                for (&ms) |*x| Maze.load(x, seed);
                st.threshold = case.threshold;
                st.grow_threshold = case.grow;
                st.region_max = case.members;
                st.last_stub = no_stub;
                if (policy.admit) jc.setAdmit(m.cpu, 16384);
                if (case.polls) jc.poll(m.cpu);
                var prng = std.Random.DefaultPrng.init(seed);
                const r = prng.random();
                var most: usize = 0;
                for (0..400) |step| {
                    Host.mode = switch (r.uintLessThan(u32, 8)) {
                        0, 1 => .now,
                        2 => .refuse,
                        else => .later,
                    };
                    const budget = 1 + r.uintLessThan(u64, 12000);
                    try t.expectEqual(ms[1].runRef(budget), m.run(budget));
                    try same(m, &ms[1]);
                    try check(m);
                    most = @max(most, Host.waiting());
                    for (0..12) |_| if (r.uintLessThan(u32, 4) == 0) {
                        Host.install(r.uintLessThan(usize, Host.jobs.len)) catch |e| if (e != error.NoJob) return e;
                    };
                    if (case.polls and r.boolean()) jc.poll(m.cpu);
                    if (case.polls and step % 100 == 99) for (0..4097) |_| jc.poll(m.cpu);
                    if (r.uintLessThan(u32, 6) == 0) {
                        const k = r.uintLessThan(u64, Maze.n);
                        const word = addi(k & 7, 1 + r.uintLessThan(u32, 100));
                        for (&ms) |*x| patch(x, Maze.pcOf(k), word);
                    }
                    if (r.uintLessThan(u32, 16) == 0) m.cpu.resetNursery();
                    if (r.uintLessThan(u32, 100) == 0) {
                        m.cpu.resetCache();
                        try t.expectEqual(0, Host.waiting());
                        try t.expectEqual(0, st.live_slots);
                    }
                    try check(m);
                }
                try t.expect(st.compiles > 50 and st.grows + st.exit_grows > 10 and st.fails > 5 and most > 3);
                if (policy.safe_grow and case.polls) try t.expectEqual(no_stub, st.last_stub);
            }
        }

        // ---- density ------------------------------------------------------------

        test "a64 jit v27: a short block that returns to interpreted code at once stays there" {
            var m = try init(base, &three);
            defer done(&m);
            const st = &m.cpu.priv.jit;
            const refused = policy.density and policy.min_insns > 2;
            jc.setThreshold(m.cpu, 16384);
            for (0..8192) |_| try runAt(&m, base, 1);
            const x = try at(&m, base);
            try t.expectEqual(@intFromBool(!refused), st.compiles);
            if (refused) {
                // Half of the count stays, and it is judged again and again.
                try t.expectEqual(8192, x.jx.st);
                try t.expectEqual(8190 * policy.min_insns / 2, x.jx.hits >> 3);
                for (0..20000) |_| try runAt(&m, base, 1);
                try t.expectEqual(0, st.compiles);
                try t.expect(x.jx.st != jc.never and x.jx.st <= 8192);
                // A neighbour does without it, and is not held back.
                const y = try hot(&m, base + 16);
                try runAt(&m, base + 16, 2);
                try t.expect(jc.slotOf(y) != 0 and jc.slotOf(x) == 0);
                try t.expectEqual(1, st.compiles);
            }
            // A short countdown says little.
            jc.setThreshold(m.cpu, 1000);
            for (0..500) |_| try runAt(&m, base + 32, 3);
            try t.expect(jc.slotOf(try at(&m, base + 32)) != 0);
        }

        test "a64 jit v27: loops of short blocks are compiled whatever joins them" {
            // x1 counts the passes; each loop is entered once a run.
            const Loop = struct { a: []const u32, far: []const u32 = &.{svc}, hot: u64 = base + 4 };
            const far = base + 4096;
            const subs = 0xf1000421; // subs x1, x1, #1
            const bne_far: u32 = 0x54000001 | (@as(u32, @truncate((base + 4 -% (far + 4)) >> 2)) & 0x7ffff) << 5;
            for ([_]Loop{
                // One block that branches to itself.
                .{ .a = &.{ movz(1, 100), subs, 0x54ffffe1, svc } },
                // Two blocks on two pages.
                .{ .a = &.{ movz(1, 100), nop, b(base + 8, far) }, .far = &.{ subs, bne_far, svc } },
                // Two blocks that go on through a register: br x2, br x3.
                .{ .a = &.{ movz(1, 100), nop, 0xd61f0040 }, .far = &.{ subs, 0x54000040, 0xd61f0060, svc } },
                // Two self-loops that lead to each other every second pass,
                // and so cannot share a region: subs, b.eq svc, tbz x1, #0,
                // +12, nop, b loop, nop, b loop.
                .{ .a = &.{ movz(1, 100), subs, 0x540000c0, 0x36000061, nop, b(base + 20, base + 4), nop, b(base + 28, base + 4), svc }, .hot = base + 24 },
            }) |loop| {
                var m = try init(base, &.{});
                defer done(&m);
                m.code(far, loop.far);
                m.code(base, loop.a);
                m.regs.x[2] = far;
                m.regs.x[3] = base + 4;
                jc.setThreshold(m.cpu, 16384);
                for (0..400) |_| {
                    m.regs.pc = base;
                    try t.expectEqual(mach.EV_SYSCALL, m.run(2000));
                    try t.expectEqual(0, m.regs.x[1]);
                }
                try t.expect(jc.slotOf(try at(&m, loop.hot)) != 0);
            }
        }

        test "a64 jit v27: a short block is compiled when compiled code comes before or after it" {
            leaves(false);
            defer leaves(true);
            for ([_]bool{ true, false }) |before| {
                var m = try init(base, &.{});
                defer done(&m);
                const far = base + 4096;
                const long: [40]u32 = @splat(nop);
                m.code(far, &.{ nop, if (before) svc else b(far + 4, base) });
                m.code(base, &(long ++ .{if (before) b(base + 160, far) else svc}));
                const x = try hot(&m, base);
                _ = m.run(100);
                try t.expect(jc.slotOf(x) != 0);
                jc.setThreshold(m.cpu, 16384);
                for (0..9000) |_| {
                    m.regs.pc = if (before) base else far;
                    try t.expectEqual(mach.EV_SYSCALL, m.run(100));
                }
                try t.expect(jc.slotOf(try at(&m, far)) != 0);
            }
        }

        test "a64 jit v27: what counts is how much runs through all blocks of a region" {
            if (!policy.density or policy.min_insns < 6 or policy.min_insns > 60) return error.SkipZigTest;
            // The kernel enters a block that goes on to the one it is a target
            // of (cbz x2, far): 5 instructions, or min_insns + 4.
            const far = base + 4096;
            for ([_]usize{ 1, policy.min_insns }) |n| {
                var words: [64]u32 = @splat(nop);
                words[0] = 0xb4000002 | 1024 << 5;
                words[n + 1] = svc;
                var m = try init(base, &.{});
                defer done(&m);
                m.code(base, words[0 .. n + 2]);
                m.code(far, &.{ nop, b(far + 4, base) });
                m.regs.x[2] = 1;
                jc.setThreshold(m.cpu, 16384);
                for (0..16384 / (n + 2) + 100) |_| try runAt(&m, far, 0);
                const home = jc.slotOf(try at(&m, base));
                try t.expectEqual(n != 1, home != 0);
                try t.expectEqual(home, jc.slotOf(try at(&m, far)));
            }
        }

        test "a64 jit v27: a long block is compiled whatever short ones lead to it" {
            if (!policy.density or policy.min_insns < 3) return error.SkipZigTest;
            // The last of min_insns instructions is svc; the block after it
            // may branch to the first (cbz x2), but returns to the kernel.
            const n = policy.min_insns;
            const long: [n - 1]u32 = @splat(nop);
            var m = try init(base, &(long ++ .{ svc, 0xb4000002 | (0x80000 - n) << 5, svc }));
            defer done(&m);
            jc.setThreshold(m.cpu, 16384);
            m.regs.x[2] = 1;
            const x = try at(&m, base);
            const y = try at(&m, base + 4 * n);
            for (0..5000) |_| try runAt(&m, y.pc, 0);
            for (0..16384 / n) |_| try runAt(&m, base, 0);
            try t.expect(jc.slotOf(x) != 0 and jc.slotOf(y) == 0);
        }

        test "a64 jit v27: a hot page is compiled without its short blocks, and not for the sake of one" {
            if (!policy.density or policy.min_insns < 3 or policy.min_insns > 36) return error.SkipZigTest;
            for ([_]bool{ true, false }) |short| {
                var m = try init(base, &numbered(1, 2));
                defer done(&m);
                const st = &m.cpu.priv.jit;
                const long = [_]u64{ base + 0x100, base + 0x200 };
                for (long) |pc| @memcpy(m.at(pc)[0..160], std.mem.sliceAsBytes(&(@as([39]u32, @splat(movz(0, 7))) ++ .{svc})));
                for (0..100) |_| {
                    try runAt(&m, base, 1);
                    for (long) |pc| try runAt(&m, pc, 7);
                }
                jc.setPageHeat(m.cpu, 8192);
                st.page_heat[base >> 12] = 8191;
                try if (short) runAt(&m, base, 1) else runAt(&m, long[0], 7);
                try t.expectEqual(@intFromBool(!short), st.compiles);
                try t.expectEqual(0, jc.slotOf(try at(&m, base)));
                for (long) |pc| try t.expectEqual(!short, jc.slotOf(try at(&m, pc)) != 0);
                // Once per page: the count does not start again.
                const heat = st.page_heat[base >> 12];
                for (0..9) |_| try runAt(&m, base, 1);
                try t.expectEqual(heat, st.page_heat[base >> 12]);
            }
        }

        test "a64 jit v27: a block's count of entries follows its countdown" {
            if (!policy.visits) return error.SkipZigTest;
            // The fourth block may branch to the third (cbz x2).
            var m = try init(base, &(three ++ .{ movz(0, 4), 0xb4000002 | 0x7fffb << 5, svc }));
            defer done(&m);
            m.regs.x[2] = 1;
            for (0..100) |_| try runAt(&m, base, 1);
            const x = try at(&m, base);
            try t.expectEqual(high - 200, x.jx.st);
            try t.expectEqual(99 * policy.min_insns, x.jx.hits >> 3);
            // Decoded again after a reset of the nursery: both go on.
            m.cpu.resetNursery();
            try t.expectEqual(kwemu.op_gone, x.op);
            try runAt(&m, base, 1);
            try t.expectEqual(high - 202, x.jx.st);
            try t.expectEqual(100 * policy.min_insns, x.jx.hits >> 3);
            // A lower threshold starts both anew.
            for (0..100) |_| try runAt(&m, base + 32, 3);
            jc.setThreshold(m.cpu, 16384);
            for (0..2) |_| try runAt(&m, base, 1);
            try t.expectEqual(16384 - 4, x.jx.st);
            try t.expectEqual(policy.min_insns, x.jx.hits >> 3);
            // Nothing is known of a block that has not run since.
            _ = try hot(&m, base + 48);
            try runAt(&m, base + 48, 4);
            try t.expect(jc.slotOf(try at(&m, base + 32)) != 0);
        }

        // ---- admission ------------------------------------------------------------

        /// 12 pages with a block of 40 instructions each.
        fn dense() !Machine {
            var m = try init(base, &.{});
            for (0..12) |k| m.code(base + k * 4096, &(@as([39]u32, @splat(movz(0, 7))) ++ .{svc}));
            jc.setAdmit(m.cpu, 65536);
            return m;
        }
        /// Let block k reach the point of early admission; whether it compiled.
        fn arrive(m: *Machine, k: u64) !bool {
            const x = try at(m, base + k * 4096);
            const st = &m.cpu.priv.jit;
            const compiles = st.compiles;
            x.jx = .{ .st = high - 65536 + 8, .hits = 1638 * policy.entry + 7 };
            try runAt(m, x.pc, 7);
            if (st.compiles == compiles) try t.expectEqual(high - 65536 - 32, x.jx.st);
            return st.compiles != compiles;
        }

        test "a64 jit v27: dense blocks compile early, a few per poll, with few in flight and room in the pool" {
            if (!policy.admit) return error.SkipZigTest;
            var m = try dense();
            defer done(&m);
            const st = &m.cpu.priv.jit;
            for (0..6) |k| try t.expectEqual(k < policy.admit_burst, try arrive(&m, k));
            jc.poll(m.cpu);
            st.evictions = 1;
            try t.expect(!try arrive(&m, 4));
            st.evictions = 0;
            st.live_slots += jc.npool / 2 - 4;
            try t.expect(!try arrive(&m, 4));
            st.live_slots -= 1;
            try t.expect(try arrive(&m, 4));
            st.live_slots -= jc.npool / 2 - 5;
            try check(&m);
            m.cpu.resetCache();
            // In flight: whatever polls come, no more than admit_inflight.
            Host.mode = .later;
            var n: usize = 0;
            for (0..5) |_| {
                jc.poll(m.cpu);
                for (0..12) |k| {
                    if ((try at(&m, base + k * 4096)).jx.st == jc.never) continue; // held
                    if (jc.slotOf(try at(&m, base + k * 4096)) == 0) n += @intFromBool(try arrive(&m, k));
                }
                try t.expect(n <= policy.admit_inflight);
            }
            try t.expectEqual(policy.admit_inflight, n);
            try Host.install(3);
            jc.poll(m.cpu);
            var more: usize = 0;
            for (8..12) |k| more += @intFromBool(try arrive(&m, k));
            try t.expectEqual(1, more);
            // The kernel takes it back.
            Host.mode = .now;
            jc.setAdmit(m.cpu, 0);
            for (0..12) |k| Host.install(k) catch |e| if (e != error.NoJob) return e;
            jc.poll(m.cpu);
            try t.expect(!try arrive(&m, 11));
            try check(&m);
        }

        test "a64 jit v27: neither a short block nor a loop that ran once is admitted, a loop that returns is" {
            if (!policy.admit) return error.SkipZigTest;
            var m = try init(base, &three);
            defer done(&m);
            const st = &m.cpu.priv.jit;
            jc.setAdmit(m.cpu, 65536);
            const x = try at(&m, base);
            x.jx = .{ .st = high - 65536 + 1, .hits = 32767 * policy.entry + 7 };
            try runAt(&m, base, 1);
            try t.expectEqual(high - 65536 - 1, x.jx.st);
            try t.expectEqual(32768 * policy.min_insns, x.jx.hits >> 3);
            // movz x1, #; subs x1, x1, #1; b.ne -4; svc
            const loop = [_]u32{ 0, 0xf1000421, 0x54ffffe1, svc };
            for ([_]u32{ 65535, 2000, 2000 }, 1..) |passes, k| {
                const pc = base + k * 4096;
                m.code(pc, &loop);
                patch(&m, pc, movz(1, passes));
                if (k == 3) jc.setAdmit(m.cpu, 0);
                jc.poll(m.cpu);
                for (0..if (k == 1) 1 else 30) |_| {
                    m.regs.pc = pc;
                    try t.expectEqual(mach.EV_SYSCALL, m.run(200000));
                }
                try t.expectEqual(k == 2, jc.slotOf(try at(&m, pc + 4)) != 0);
            }
            try t.expectEqual(1, st.compiles);
        }

        // ---- block cache ----------------------------------------------------------

        fn shrink(m: *Machine, nursery: u64) void {
            m.cpu.priv.nursery = nursery;
            m.cpu.priv.ten_mask = 4095;
            m.cpu.resetCache();
        }

        test "a64 jit v27: the nursery keeps what runs, drops what does not, and struct kw_cpu keeps its size" {
            try t.expectEqual(24 << 20, kwemu.cpu_size);
            try t.expect(@sizeOf(kwemu.Cpu) <= kwemu.cpu_size);
            if (!policy.slide) return error.SkipZigTest;
            var m = try init(base, &numbered(512, 2));
            defer done(&m);
            shrink(&m, 600); // two or three laps of the page's blocks
            const p = &m.cpu.priv;
            const x = try at(&m, base);
            var laps: usize = 0;
            var head: u64 = 0;
            for (1..512) |k| {
                const cold = try at(&m, base + 8 * k);
                laps += @intFromBool(p.ops_used < head);
                head = p.ops_used;
                try t.expect(x.op != kwemu.op_gone); // v26: every lap
                try runAt(&m, base, 1);
                try t.expectEqual(high - 2 * k, x.jx.st);
                try runAt(&m, cold.pc, k + 1);
                if (k > 200) try t.expectEqual(kwemu.op_gone, (try find(&m, base + 8 * (k - 200))).op);
            }
            try t.expect(laps >= 3);
            // Dropped blocks keep their countdown, as in v26.
            const early = try find(&m, base + 8);
            try t.expectEqual(high - 2, early.jx.st);
            try runAt(&m, base + 8, 2);
            try t.expectEqual(high - 4, early.jx.st);
            // Compiled code outlives laps and resets.
            x.jx.st = 1;
            try runAt(&m, base, 1);
            const op = x.op;
            for (1..512) |k| try runAt(&m, base + 8 * k, k + 1);
            try t.expectEqual(op, x.op);
            m.cpu.resetNursery();
            try t.expectEqual(op, x.op);
            try t.expectEqual(0, p.ops_used + p.old_next + p.old_end);
            for (1..512) |k| try runAt(&m, base + 8 * k, k + 1);
            m.cpu.resetCache();
            try t.expectEqual(0, p.ops_used + p.old_next + p.old_end);
            try runAt(&m, base, 1);
        }
        /// The table entry of the block at pc, without a lookup.
        fn find(m: *Machine, pc: u64) !*Block {
            for (&m.cpu.priv.blocks) |*x| if (x.pc == pc) return x;
            return error.NotThere;
        }

        test "a64 jit v27: laps of any length retire each record once, and a lap that all runs still ends" {
            if (!policy.slide) return error.SkipZigTest;
            var prng = std.Random.DefaultPrng.init(7);
            const r = prng.random();
            // Blocks of 1 to 64 instructions: laps end at different offsets,
            // and records straddle the end of the one before.
            var words: [1024]u32 = @splat(0x91000400); // add x0, x0, #1
            var starts: [64]u16 = undefined;
            var n: usize = 0;
            var i: usize = 0;
            while (n < starts.len) : (n += 1) {
                const len = r.uintLessThan(usize, 64);
                if (i + len >= words.len) break;
                words[i + len] = svc;
                starts[n] = @intCast(i);
                i += len + 1;
            }
            var m = try init(base, &words);
            defer done(&m);
            for ([_]u64{ tier.Blocks.max_slots + 2, 401, 600, 777, 1500 }) |size| {
                shrink(&m, size);
                const p = &m.cpu.priv;
                for (0..3000) |k| {
                    // Half of them from a few that run all the time.
                    const j = if (r.boolean()) r.uintLessThan(usize, 6) else r.uintLessThan(usize, n);
                    const pc = base + 4 * @as(u64, starts[j]);
                    m.regs.x[0] = 0;
                    try runAt(&m, pc, (std.mem.indexOfScalarPos(u32, &words, starts[j], svc).? - starts[j]));
                    try t.expect(p.ops_used <= p.nursery and p.old_end <= p.nursery);
                    if (k % 500 == 499) m.cpu.flushAll();
                }
                // Every block in the nursery owns the record in front of it.
                for (&p.blocks, 0..) |*x, e| {
                    if (x.pc == std.math.maxInt(u64) or x.op >= p.nursery) continue;
                    try t.expectEqual(e, @as(u32, @truncate(p.ops[x.op - 1].lo)));
                }
            }
        }

        test "a64 jit v27: IC IVAU and stores through an alias reach blocks that moved" {
            if (!policy.slide) return error.SkipZigTest;
            // The code that changes is entered by the kernel, or called from
            // another page (kw-v27-leaf.py: it is a part of the caller's block,
            // unless it is at the start of its page).
            for ([_]bool{ false, true }) |called| {
                var m = try init(base, &numbered(512, 2));
                defer done(&m);
                shrink(&m, 600);
                const code = base + 0x10010;
                const alias = base + 0x20010;
                const pa = m.frame();
                m.map(code - 16, pa, 2 | 4 | 8);
                m.map(alias - 16, pa, 2 | 4);
                const ret: u32 = 0xd65f03c0;
                @memcpy(m.bytes(pa)[16..24], std.mem.sliceAsBytes(&[_]u32{ movz(0, 0), if (called) ret else svc }));
                const writer = base + 0x30000;
                // str w5, [x6]; dc cvau, x7; dsb ish; ic ivau, x7; dsb ish; isb; svc
                m.code(writer, &.{ 0xb90000c5, 0xd50b7b27, 0xd5033b9f, 0xd50b7527, 0xd5033b9f, 0xd5033fdf, svc });
                m.code(writer + 4096, &.{ 0xb90000c5, svc });
                m.regs.x[7] = code;
                const caller = base + 0x40000;
                m.code(caller, &.{ b(caller, code) | 1 << 31, svc }); // bl
                const entry: u64 = if (called) caller else code;
                const x = try at(&m, entry);
                for (1..512) |k| {
                    try runAt(&m, base + 8 * k, k + 1); // laps go by
                    try runAt(&m, entry, (k - 1) / 5);
                    try t.expect(x.op != kwemu.op_gone);
                    if (k % 5 != 0) continue;
                    m.regs.x[5] = movz(0, k / 5);
                    m.regs.x[6] = if (k % 2 == 0) alias else code;
                    // This CPU sees its own stores without the IC IVAU.
                    m.regs.pc = writer + @as(u64, if (k % 3 == 0) 4096 else 0);
                    try t.expectEqual(mach.EV_SYSCALL, m.run(100));
                    try runAt(&m, entry, k / 5);
                }
            }
        }

        test "a64 jit v27: four blocks that share a set of the block table are decoded once" {
            if (!policy.slide) return error.SkipZigTest;
            var m = try init(base, &.{});
            defer done(&m);
            const pcs = try sharing(&m);
            var ops: [4]u32 = undefined;
            for (0..200) |round| {
                for (pcs, &ops, 0..) |pc, *op, k| {
                    try runAt(&m, pc, k + 1);
                    const x = try at(&m, pc);
                    if (round == 0) op.* = x.op;
                    try t.expectEqual(op.*, x.op);
                }
            }
            // A changed one is decoded where it is, also as the hottest of them,
            // and compiles there.
            for (pcs, 0..) |pc, k| {
                for (0..9) |_| try runAt(&m, pc, k + 1);
                patch(&m, pc, movz(0, k + 11));
                for (pcs, 0..) |other, j| {
                    try runAt(&m, other, j + 1 + @as(u64, if (j <= k) 10 else 0));
                    var entries: usize = 0;
                    for (&m.cpu.priv.blocks) |*x| entries += @intFromBool(x.pc == other);
                    try t.expectEqual(1, entries);
                }
            }
            for (pcs, 0..) |pc, k| {
                const x = try hot(&m, pc);
                try runAt(&m, pc, k + 11);
                try t.expect(jc.slotOf(x) != 0);
                for (pcs, 0..) |other, j| try runAt(&m, other, j + 11);
            }
            try check(&m);
        }
    };
}
