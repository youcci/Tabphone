// SPDX-License-Identifier: GPL-2.0-only
// Run zig test kw-v26-opt-test.zig in the patched tree. zig build test
// additionally instantiates Integration with the actual wasm64 JIT.
const std = @import("std");
const t = std.testing;
const v26 = @import("src/emu/kwv26.zig");

test "v26: FIFO removes arbitrary stale submissions and rotates fairly" {
    var q: v26.Book = .{};
    for (0..v26.slots) |i| q.push(i);
    q.remove(1);
    q.remove(1);
    q.remove(v26.slots - 1);
    q.remove(0);
    try t.expectEqual(3, q.first);
    try t.expectEqual(v26.slots - 1, q.last);
    q.push(0);
    for (2..v26.slots - 1) |i| {
        try t.expectEqual(i + 1, q.first);
        q.remove(i);
    }
    try t.expect(q.waiting(0));
    q.remove(0);
    try t.expectEqual(0, q.count);
    try t.expectEqual(0, q.first);
    try t.expectEqual(0, q.last);
}

test "v26: unlink either end before recycling slot zero or the last slot" {
    var q: v26.Book = .{};
    const end = v26.slots - 1;
    for ([_]usize{ 0, end }) |i| {
        q.pair(0, end, 99);
        try t.expectEqual(1, q.shadow_parent[end]);
        try t.expectEqual(99, q.shadow_parent_gen[end]);
        try t.expectEqual(end + 1, q.shadow_child[0]);
        q.detach(i);
        try t.expect(!q.paired(0) and !q.paired(end));
        q.pair(end, 0, 100);
        try t.expectEqual(100, q.shadow_parent_gen[0]);
        q.detach(i);
    }
}

fn example(first: u64) v26.Recipe {
    var r: v26.Recipe = undefined;
    r.entry_pc = first;
    r.count = v26.members;
    r.code_hash64 = first ^ 0xcafe;
    r.feat_flags = 33;
    r.isa = 0xaaaabbbbccccdddd;
    for (0..r.count) |i| r.member_pcs[i] = first + i * 4;
    return r;
}

test "v26: every PC indexes a single coherent recipe, stale aliases and torn writers miss" {
    try t.expect(@sizeOf(v26.Directory) <= 46 * 1024);
    const dir = try t.allocator.create(v26.Directory);
    defer t.allocator.destroy(dir);
    dir.* = .{};
    const a = example(0x10_000);
    var out: v26.Recipe = undefined;
    try t.expect(!dir.read(a.entry_pc, &out));
    try t.expect(dir.publish(&a));
    for (a.member_pcs) |pc| {
        try t.expect(dir.read(pc, &out));
        try t.expectEqualDeep(a, out);
    }
    const idx = v26.Directory.index(a.entry_pc) & (dir.buckets.len - 1);
    const bucket = &dir.buckets[idx];
    bucket.seq |= 1;
    try t.expect(!dir.read(a.entry_pc, &out));
    try t.expect(!dir.publish(&a));
    bucket.seq = 0x03ff_fffe;
    var pc: u64 = 0x20_000;
    while ((v26.Directory.index(pc) & (dir.buckets.len - 1)) != idx) pc += 4;
    const b = example(pc);
    try t.expect(dir.publish(&b));
    try t.expect(!dir.read(a.entry_pc, &out));
    try t.expect(dir.read(b.entry_pc, &out));
    try t.expectEqualDeep(b, out);
    bucket.data.count = v26.members + 1;
    try t.expect(!dir.read(pc, &out));
    bucket.data.count = 2;
    bucket.data.member_pcs[1] = pc;
    try t.expect(!dir.read(pc, &out));
}

test "v26: concurrent writers never publish a mixture of two recipes" {
    const dir = try t.allocator.create(v26.Directory);
    defer t.allocator.destroy(dir);
    dir.* = .{};
    const a = example(0x802000);
    var b = a;
    b.code_hash64 ^= 1;
    b.isa ^= 1;
    for (b.member_pcs[1..]) |*pc| pc.* += 4096;
    const Writer = struct {
        fn run(d: *v26.Directory, r: *const v26.Recipe) void {
            for (0..10000) |_| _ = d.publish(r);
        }
    };
    const wa = try std.Thread.spawn(.{}, Writer.run, .{ dir, &a });
    defer wa.join();
    const wb = try std.Thread.spawn(.{}, Writer.run, .{ dir, &b });
    defer wb.join();
    var out: v26.Recipe = undefined;
    for (0..20000) |_| {
        if (dir.read(a.entry_pc, &out))
            try t.expectEqualDeep(if (out.isa == a.isa) a else b, out);
    }
}

test "v26: flat dispatch distinguishes forward, self, backward and indirect edges" {
    var plan: v26.FlatPlan = .{};
    try t.expect(!plan.backward and plan.incoming == 0 and plan.loops == 0);
    plan.edge(0, 31);
    try t.expect(!plan.backward);
    try t.expectEqual(1 << 31, plan.incoming);
    plan.edge(2, 2);
    try t.expectEqual(4, plan.loops);
    plan.edge(2, 1);
    try t.expect(plan.backward);
    plan = .{};
    plan.indirect(0);
    try t.expect(plan.backward and plan.loops == 1 and plan.incoming == 0xffff_ffff);
}

// Exercise a real empty table slot during the delay. The only postponed
// operation is calling the synchronous test host with the submitted bytes.
pub const Host = struct {
    const Job = struct { len: usize, slot: u32, flags: u32 };
    var bytes: [65024]u8 = undefined;
    var pending: ?Job = null;
    var next: enum { immediate, delay, fail } = .immediate;

    extern "unkernel" fn kw_host_jit_compile(ptr: [*]const u8, len: usize, slot: u32, flags: u32) i32;
    extern "unkernel" fn kw_host_jit_free(slot: u32) void;

    pub fn submit(ptr: [*]const u8, len: usize, slot: u32, flags: u32) i32 {
        const mode = next;
        next = .immediate;
        switch (mode) {
            .immediate => return kw_host_jit_compile(ptr, len, slot, flags),
            .fail => return -1,
            .delay => {
                std.debug.assert(pending == null);
                @memcpy(bytes[0..len], ptr[0..len]);
                pending = .{ .len = len, .slot = slot, .flags = flags };
                return 0;
            },
        }
    }

    fn complete() !void {
        const j = pending orelse return error.NoJob;
        pending = null;
        try t.expectEqual(0, kw_host_jit_compile(&bytes, j.len, j.slot, j.flags));
    }

    pub fn release(slot: u32) void {
        if (pending) |j| {
            if (j.slot == slot) {
                pending = null;
                return;
            }
        }
        kw_host_jit_free(slot);
    }
};

pub fn Integration(comptime mach: type, comptime tier: type, comptime jc: type, comptime Jit: type, comptime hook: anytype) type {
    return struct {
        const Machine = mach.Machine;
        const svc = mach.svc0;
        const page = 0x350000;
        const prog = [_]u32{ 0xd2800020, svc, 0xd2800040, svc, 0xd2800060, svc };

        fn init(pc: u64, words: []const u32) !Machine {
            var m = try Machine.init(t.allocator);
            m.code(pc, words);
            m.cpu.priv.jit.threshold = 262144;
            return m;
        }

        fn runAt(m: *Machine, pc: u64, want: u64) !void {
            m.regs.pc = pc;
            try t.expectEqual(mach.EV_SYSCALL, m.run(30));
            try t.expectEqual(want, m.regs.x[0]);
        }

        test "a64 jit v26: deferred sorted 16-member growth leaves all old entries live until table.set" {
            if (!v26.shadow) return error.SkipZigTest;
            var words: [32]u32 = undefined;
            for (0..16) |k| {
                words[k * 2] = 0xd2800020 + (@as(u32, @intCast(k)) << 5);
                words[k * 2 + 1] = svc;
            }
            var m = try init(page, &words);
            defer m.deinit();
            defer jc.clearGlobalCompiled();
            const st = &m.cpu.priv.jit;
            // With chaining, findRegion only grows a multi-home region
            // when it contains a stale entry. Without it, grow 15 to 16.
            st.region_max = if (st.chain) 17 else 16;
            const start: usize = if (st.chain) 0 else 1;
            for (start..16) |k| (try m.cpu.lookupIn(tier.Blocks, page + 8 * k)).jx.st = 1;
            try runAt(&m, page + 8, 2);
            const first = try m.cpu.lookupIn(tier.Blocks, page);
            const old = try m.cpu.lookupIn(tier.Blocks, page + 8);
            const i = jc.slotOf(old) - 1;
            if (st.chain) {
                try t.expectEqual(jc.slotOf(old), jc.slotOf(first));
                jc.drop(m.cpu, first);
            } else try t.expectEqual(0, jc.slotOf(first));
            first.jx.st = 1;
            st.hand = i; // the regular clock could evict this very parent
            const gen = st.slot_gen[i];
            Host.next = .delay;
            try runAt(&m, page, 1);
            const j = jc.slotOf(first) - 1;
            try t.expect(i != j and jc.slotInstalled(i) and !jc.slotInstalled(j));
            try t.expectEqual(i + 1, st.installs.shadow_parent[j]);
            try t.expectEqual(gen, st.installs.shadow_parent_gen[j]);
            try t.expectEqual(2, st.live_slots);
            const hb = st.handbacks;
            for (1..16) |k| {
                const b = try m.cpu.lookupIn(tier.Blocks, page + 8 * k);
                try t.expectEqual(i + 1, jc.slotOf(b));
                try runAt(&m, b.pc, k + 1);
            }
            try t.expectEqual(hb, st.handbacks);
            try t.expectEqual(gen, st.slot_gen[i]);
            try Host.complete();
            try runAt(&m, page + 8, 2);
            try t.expect(!jc.slotInstalled(i) and jc.slotInstalled(j));
            try t.expectEqual(1, st.live_slots);
            try t.expectEqual(0, st.installs.count);
            try t.expectEqual(1, st.grows);
            try t.expect(st.slot_gen[i] != gen);
            for (0..16) |k| {
                const b = try m.cpu.lookupIn(tier.Blocks, page + 8 * k);
                try t.expectEqual(j + 1, jc.slotOf(b));
                try t.expectEqual(k, jc.memberOf(b));
                try t.expectEqual(b.op, st.member_op[j][k]);
            }
        }

        test "a64 jit v26: SMC replaces the parent while a shadow is still queued" {
            if (!v26.shadow) return error.SkipZigTest;
            const pc = page + 0x7000;
            var m = try init(pc, &prog);
            defer m.deinit();
            defer jc.clearGlobalCompiled();
            const a = try m.cpu.lookupIn(tier.Blocks, pc);
            a.jx.st = 1;
            try runAt(&m, pc, 1);
            const b = try m.cpu.lookupIn(tier.Blocks, pc + 8);
            b.jx.st = 1;
            Host.next = .delay;
            try runAt(&m, b.pc, 2);
            std.mem.writeInt(u32, m.at(pc)[0..4], 0xd28000e0, .little);
            m.cpu.flushAll();
            try runAt(&m, pc, 7);
            try t.expectEqual(0, jc.slotOf(a));
            try Host.complete();
            try runAt(&m, b.pc, 2);
            try runAt(&m, pc, 7);
            try t.expectEqual(0, jc.slotOf(a));
            try t.expectEqual(0, m.cpu.priv.jit.installs.count);
        }

        test "a64 jit v26: sync grow at limit 16, flush during submission and pool pressure" {
            if (!v26.shadow) return error.SkipZigTest;
            for ([_]bool{ false, true }) |pressure| {
                var m = try init(page + 0x1000, &prog);
                defer m.deinit();
                defer jc.clearGlobalCompiled();
                const st = &m.cpu.priv.jit;
                const pc = m.regs.pc;
                st.region_max = 16;
                const a = try m.cpu.lookupIn(tier.Blocks, pc + 8);
                a.jx.st = 1;
                try runAt(&m, a.pc, 2);
                const b = try m.cpu.lookupIn(tier.Blocks, pc);
                b.jx.st = 1;
                const old = jc.slotOf(a) - 1;
                const gen = st.slot_gen[old];
                if (pressure) st.live_slots = jc.npool - 256;
                hook.* = .{ .cpu = m.cpu, .flush_every = 1 };
                defer hook.* = .{};
                try runAt(&m, pc, 1);
                try t.expectEqual(1, hook.flushes);
                try t.expectEqual(0, m.cpu.jit_busy);
                try t.expectEqual(0, m.cpu.flush_all);
                try t.expectEqual(jc.slotOf(b), jc.slotOf(a));
                try t.expectEqual(0, jc.memberOf(b));
                try t.expectEqual(1, jc.memberOf(a));
                try t.expectEqual(1, st.grows);
                try t.expect(st.slot_gen[old] != gen);
                try t.expectEqual(if (pressure) @as(u32, jc.npool - 256) else 1, st.live_slots);
                st.live_slots = 1;
                try runAt(&m, a.pc, 2);
            }
        }

        test "a64 jit v26: failure, parent reuse, child cancellation and reset cannot retire the wrong slot" {
            if (!v26.shadow) return error.SkipZigTest;
            const Case = enum { reject, reuse, cancel, reset };
            for ([_]Case{ .reject, .reuse, .cancel, .reset }, 0..) |scenario, k| {
                const pc = page + 0x2000 + k * 4096;
                var m = try init(pc, &prog);
                defer m.deinit();
                defer jc.clearGlobalCompiled();
                const st = &m.cpu.priv.jit;
                const a = try m.cpu.lookupIn(tier.Blocks, pc);
                a.jx.st = 1;
                try runAt(&m, pc, 1);
                const i = jc.slotOf(a) - 1;
                const gen = st.slot_gen[i];
                const b = try m.cpu.lookupIn(tier.Blocks, pc + 8);
                b.jx.st = 1;
                Host.next = if (scenario == .reject) .fail else .delay;
                try runAt(&m, b.pc, 2);
                try t.expectEqual(gen, st.slot_gen[i]);
                try t.expectEqual(i + 1, jc.slotOf(a));
                switch (scenario) {
                    .reject => {
                        try t.expectEqual(1, st.fails);
                        try t.expectEqual(0, jc.slotOf(b));
                        try t.expectEqual(1, st.live_slots);
                        try runAt(&m, pc, 1);
                    },
                    .reuse => {
                        jc.evict(m.cpu, a);
                        st.hand = i;
                        st.region_max = 1;
                        const other = try m.cpu.lookupIn(tier.Blocks, pc + 16);
                        other.jx.st = 1;
                        try runAt(&m, other.pc, 3);
                        try t.expectEqual(i + 1, jc.slotOf(other));
                        try Host.complete();
                        try runAt(&m, b.pc, 2);
                        try t.expectEqual(i + 1, jc.slotOf(other));
                        try t.expectEqual(2, st.live_slots);
                    },
                    .cancel => {
                        jc.drop(m.cpu, b);
                        try t.expectEqual(1, st.live_slots);
                        try t.expect(!st.installs.paired(i));
                        try runAt(&m, pc, 1);
                    },
                    .reset => {
                        m.cpu.resetCache();
                        try t.expectEqual(0, st.live_slots);
                    },
                }
                try t.expectEqual(0, st.installs.count);
                try t.expect(Host.pending == null);
            }
        }

        test "a64 jit v26: a peer replays installed bytes from a different hot PC and local decode order" {
            if (!v26.recipes) return error.SkipZigTest;
            const pc = page + 0x9000;
            var expected: [jc.buf_size]u8 = undefined;
            var len: usize = 0;
            {
                var a = try init(pc, &prog);
                defer a.deinit();
                defer jc.clearGlobalCompiled();
                const st = &a.cpu.priv.jit;
                const a0 = try a.cpu.lookupIn(tier.Blocks, pc);
                const a1 = try a.cpu.lookupIn(tier.Blocks, pc + 8);
                a0.jx.st = 1;
                a1.jx.st = 2000;
                Host.next = .delay;
                try runAt(&a, pc, 1);
                var r: v26.Recipe = undefined;
                try t.expect(!jc.directory.read(pc, &r));
                try Host.complete();
                try runAt(&a, pc + 8, 2);
                try t.expect(jc.directory.read(pc + 8, &r));
                try t.expectEqual(2, r.count);
                try t.expectEqual(pc, r.entry_pc);
                try t.expectEqual(pc + 8, r.member_pcs[1]);
                len = st.size[jc.slotOf(a0) - 1];
                @memcpy(expected[0..len], st.buf[0..len]);
            }
            // The test host has one real table. Return A's slots before B
            // boots, preserving only the shared recipe (clear the Bloom).
            var b = try init(pc, &prog);
            defer b.deinit();
            defer jc.clearGlobalCompiled();
            const st = &b.cpu.priv.jit;
            st.hand = 91;
            const b1 = try b.cpu.lookupIn(tier.Blocks, pc + 8);
            const b0 = try b.cpu.lookupIn(tier.Blocks, pc);
            const extra = try b.cpu.lookupIn(tier.Blocks, pc + 16);
            extra.jx.st = 100;
            try runAt(&b, b1.pc, 2);
            try t.expectEqual(262144 - 2, b1.jx.st);
            try t.expectEqual(0, st.compiles);
            b1.jx.st = 1;
            try runAt(&b, b1.pc, 2);
            try t.expectEqual(92, jc.slotOf(b1));
            try t.expectEqual(jc.slotOf(b1), jc.slotOf(b0));
            try t.expectEqual(0, jc.slotOf(extra));
            try t.expectEqual(1, st.compiles);
            try t.expectEqual(len, st.size[91]);
            try t.expectEqualSlices(u8, expected[0..len], st.buf[0..len]);
            try runAt(&b, b0.pc, 1);
        }

        test "a64 jit v26: missing, remapped, modified and feature-mismatched recipes fall back locally" {
            if (!v26.recipes) return error.SkipZigTest;
            // Leave a gap after SVC so the decoder's synthetic goto
            // cannot pull in the cold sibling on the ordinary BFS path.
            const separate = [_]u32{ 0xd2800020, svc, 0, 0, 0xd2800040, svc };
            const Case = enum { missing, remapped, raw, hash, caps, isa };
            for ([_]Case{ .missing, .remapped, .raw, .hash, .caps, .isa }, 0..) |scenario, k| {
                const pc = page + 0xa000 + k * 4096;
                {
                    var a = try init(pc, &separate);
                    defer a.deinit();
                    defer jc.clearGlobalCompiled();
                    (try a.cpu.lookupIn(tier.Blocks, pc)).jx.st = 1;
                    (try a.cpu.lookupIn(tier.Blocks, pc + 16)).jx.st = 10;
                    try runAt(&a, pc, 1);
                }
                var b = try init(pc, &separate);
                defer b.deinit();
                defer jc.clearGlobalCompiled();
                const st = &b.cpu.priv.jit;
                const other = if (scenario == .missing) null else try b.cpu.lookupIn(tier.Blocks, pc + 16);
                switch (scenario) {
                    .missing => {},
                    .remapped => b.code(pc, &separate),
                    .raw => std.mem.writeInt(u32, b.at(pc + 16)[0..4], 0xd28000e0, .little),
                    .hash, .caps, .isa => {
                        var r: v26.Recipe = undefined;
                        try t.expect(jc.directory.read(pc, &r));
                        if (scenario == .hash) r.code_hash64 ^= 1;
                        if (scenario == .caps) r.feat_flags ^= jc.cap_fma;
                        if (scenario == .isa) r.isa ^= 1;
                        try t.expect(jc.directory.publish(&r));
                    },
                }
                const main = try b.cpu.lookupIn(tier.Blocks, pc);
                main.jx.st = 1;
                try runAt(&b, pc, 1);
                if (other) |o| try t.expectEqual(0, jc.slotOf(o));
                try t.expectEqual(1, st.members_total);
                try t.expectEqual(262144, st.threshold);
                try t.expectEqual(0, st.page_compiles);
                if (scenario == .raw) {
                    b.cpu.flushAll();
                    try runAt(&b, pc + 16, 7);
                }
            }
        }

        test "a64 jit v26: flat singleton removes the dispatch and disjoint branches use their own entry" {
            if (!v26.flat) return error.SkipZigTest;
            const pc = page + 0x10000;
            var m = try init(pc, &prog);
            defer m.deinit();
            defer jc.clearGlobalCompiled();
            const st = &m.cpu.priv.jit;
            st.caps &= ~jc.cap_v2;
            st.chain = false;
            const a = try m.cpu.lookupIn(tier.Blocks, pc);
            var rg: jc.Region = .{ .cpu = m.cpu, .n = 1 };
            rg.idx[0] = @intCast((@intFromPtr(a) - @intFromPtr(&m.cpu.priv.blocks)) / @sizeOf(@TypeOf(a.*)));
            var limit: usize = a.n;
            const standalone = try Jit.emitModule(m.cpu, a, null, &limit);
            st.chain = true;
            // SVC without a side exit can never enter another module.
            try t.expectEqual(standalone, try Jit.emitModule(m.cpu, a, null, &limit));
            st.chain = false;
            const singleton = try Jit.emitModule(m.cpu, a, &rg, &limit);
            try t.expect(!rg.flat_plan.backward and rg.flat_plan.loops == 0 and rg.flat_plan.incoming == 0);
            try t.expect(singleton <= standalone + 8);
            for (0..3) |k| (try m.cpu.lookupIn(tier.Blocks, pc + k * 8)).jx.st = 1;
            for (0..3) |k| try runAt(&m, pc + k * 8, k + 1);
            try t.expectEqual(1, st.compiles);
            try t.expectEqual(3, st.members_total);
        }

        test "a64 jit v26: flat forward edge checks budget and rejects a replaced target" {
            if (!v26.flat) return error.SkipZigTest;
            const pc = page + 0x12000;
            var m = try init(pc, &.{ 0xd2800020, 0x140003ff }); // MOV #1, B next page
            defer m.deinit();
            defer jc.clearGlobalCompiled();
            m.code(pc + 4096, &.{ 0x91000800, svc }); // ADD #2
            const st = &m.cpu.priv.jit;
            st.caps &= ~jc.cap_v2;
            const target = try m.cpu.lookupIn(tier.Blocks, pc + 4096);
            const a = try m.cpu.lookupIn(tier.Blocks, pc);
            a.jx.st = 1;
            m.regs.pc = pc;
            const count = m.cpu.icount;
            try t.expectEqual(mach.EV_BUDGET, m.run(2));
            try t.expectEqual(pc + 4096, m.regs.pc);
            try t.expectEqual(count + 2, m.cpu.icount);
            try t.expectEqual(jc.slotOf(a), jc.slotOf(target));
            try runAt(&m, pc, 3);
            m.code(pc + 4096, &.{ 0x91001000, svc }); // ADD #4
            try runAt(&m, pc, 5);
        }
    };
}
