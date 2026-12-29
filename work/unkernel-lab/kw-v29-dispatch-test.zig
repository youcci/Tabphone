// SPDX-License-Identifier: GPL-2.0-only
// In the patched tree, zig test kw-v29-dispatch-test.zig runs the pure
// helpers. zig build test also instantiates Integration on the wasm64 JIT.
const std = @import("std");
const t = std.testing;
const d = @import("src/emu/kwv29_dispatch.zig");

test "v29 four ways, rotating victims and the paired spill set" {
    const set = d.blockSet(0xfffc);
    try t.expectEqual(65532, set);
    for (0..8) |k| {
        try t.expectEqual(d.blockSet(0), d.blockSet((k << 16) | (k << 2)));
        try t.expectEqual(set ^ k, d.wayIndex(set, k));
    }
    const hot = std.math.maxInt(u32);
    try t.expectEqual(3, d.coldest(&.{ hot, hot, hot, hot }, 3));
    try t.expectEqual(2, d.coldest(&.{ hot, 33, 5, hot }, 1));
    const W = struct {
        fn worth(p: *const [8]u32, i: usize) u32 {
            return p[i];
        }
    };
    var heat = [_]u32{ hot, 33, 5, hot, 100, 8, 77, 4 };
    try t.expectEqual(7, d.spill(&heat, 2, W.worth));
    heat[7] = 9;
    try t.expectEqual(2, d.spill(&heat, 2, W.worth));
    try t.expectEqual(2, d.spill(&heat, 7, W.worth));
}

test "v29 evicted heat follows physical code in one cluster, bounded and generation checked" {
    var tables: [4]d.Progress(15) = @splat(.{});
    const host = 0x1_2012_3034;
    const th = 262144;
    const q = &tables[d.cluster(2)];
    q.save(host, 10, th, 1000);
    q.save(host, 10, th, 7000);
    try t.expectEqual(1000, tables[d.cluster(4)].restore(host, 10, th, 6));
    for ([_]usize{ 1, 5, 7, 8, 11, 12 }) |id| try t.expectEqual(th, tables[d.cluster(id)].restore(host, 10, th, 6));
    try t.expectEqual(d.cluster(5), d.cluster(7));
    try t.expectEqual(d.cluster(8), d.cluster(11));
    try t.expectEqual(d.cluster(0), d.cluster(15));
    try t.expectEqual(th, q.restore(host + 4096, 10, th, 6));
    try t.expectEqual(th, q.restore(host ^ 0x20004, 10, th, 6)); // same folded index
    try t.expectEqual(th, q.restore(host, 11, th, 6));
    q.save(host, 11, th, 1);
    q.clear(host, 10);
    try t.expectEqual(64, q.restore(host, 11, th, 6));
    try t.expectEqual(65, q.restore(host, 11, th, 64));
    try t.expectEqual(64, q.restore(host, 11, 2048, 4));
    try t.expectEqual(1, q.restore(host, 11, 1, 4));
    q.clear(host, 11);
    for ([_]u32{ 0, th, 1 << 31 }) |s| q.save(host, 11, th, s);
    try t.expectEqual(th, q.restore(host, 11, th, 6));
    var tokens: u32 = d.burst;
    for (0..d.burst) |_| try t.expect(d.take(&tokens));
    try t.expect(!d.take(&tokens));
}

test "v29 xfer MRU, packed member 31, precise drop, Bloom filter, short and full clears" {
    var q: d.Transfers = undefined;
    q.init();
    const pc = 0x2340;
    const set = &q.xfer[d.xferSet(pc)];
    const sm = 4095 | (31 << 12);
    const info = d.pack(0xabcde0, 64, sm, 65535);
    try t.expectEqual(0xabcde0, info & 0xffffff);
    try t.expectEqual(64, (info >> 24) & 127);
    try t.expectEqual(4095, (info >> 31) & 4095);
    try t.expectEqual(31, (info >> 43) & 31);
    try t.expectEqual(65535, info >> 48);
    const b = pc + 0x800000;
    const c = b + 0x800000;
    q.put(pc, info);
    q.put(b, 5);
    q.put(pc, info);
    try t.expectEqual(info, set[0].info);
    try t.expectEqual(b, set[1].pc);
    q.put(c, 9);
    try t.expectEqual(pc, set[1].pc);
    try t.expect(q.hasPage(pc >> 12) and !q.hasPage(3));
    q.drop(pc);
    try t.expect(set[1].pc != pc and set[0].pc == c);
    q.clear();
    try t.expect(set[0].pc != c and !q.hasPage(pc >> 12));
    for (0..300) |k| q.put(4 * k, info);
    q.clear();
    for (&q.xfer, 0..) |*ways, i| for (ways) |x| try t.expect(d.xferSet(x.pc) != i);
}

test "v29 only unconditional writes before a read kill a register or NZCV" {
    const Use = struct {
        read: u32 = 0,
        write: u32 = 0,
        flags_read: bool = false,
        flags_write: bool = false,
    };
    var p = d.Prefix{};
    p.op(Use{ .read = 2, .write = 3, .flags_read = true, .flags_write = true });
    p.op(Use{ .read = 1, .write = 6, .flags_write = true });
    try t.expectEqual(5, p.killed);
    try t.expect(!p.flags_killed);
    var other = d.Prefix{};
    other.op(Use{ .write = 1, .flags_write = true });
    try t.expectEqual(1, p.killed & other.killed);
    try t.expect(other.flags_killed and !(p.flags_killed and other.flags_killed));
}

pub fn Integration(comptime mach: type, comptime tier: type, comptime kw: type, comptime jc: type, comptime emit: type) type {
    return struct {
        const svc = 0xd4000001;
        const base = 0x100000;
        const th = 262144;

        test "a64 jit v29 all four primary ways and slide destinations survive revalidation" {
            if (!@hasDecl(kw, "block_ways")) return error.SkipZigTest;
            var m = try mach.Machine.init(t.allocator);
            defer m.deinit();
            m.cpu.priv.jit.threshold = th;
            const n = if (jc.policy.slide) 8 else 4;
            var pcs: [n + 1]u64 = undefined;
            for (&pcs, 0..) |*pc, k| {
                pc.* = base + (k << 16) + (k << 2);
                var words = [_]u32{svc} ** 9;
                words[k] = svc;
                m.code(pc.* & ~@as(u64, 4095), &words);
            }
            var entries: [n]*kw.Block = undefined;
            for (pcs[0..n], &entries, 0..) |pc, *entry, k| {
                entry.* = try m.cpu.lookupIn(tier.Blocks, pc);
                entry.*.jx.st = if (k == 0) th - 1 else th / 2;
            }
            m.cpu.flushAll();
            for (pcs[0..n], entries) |pc, entry| {
                try t.expectEqual(entry, try m.cpu.lookupIn(tier.Blocks, pc));
                try t.expectEqual(entry, try m.cpu.lookupIn(tier.Blocks, pc));
            }
            const replaced = try m.cpu.lookupIn(tier.Blocks, pcs[n]);
            try t.expectEqual(entries[0], replaced);
            if (@hasDecl(jc, "saveProgress")) {
                const restored = try m.cpu.lookupIn(tier.Blocks, pcs[0]);
                try t.expectEqual(th - 1, restored.jx.st);
            }
        }

        test "a64 jit v29 sibling vCPU at a different VA, IC IVAU and capped ready calls" {
            if (!@hasDecl(jc, "saveProgress")) return error.SkipZigTest;
            var m = try mach.Machine.init(t.allocator);
            defer m.deinit();
            const peer = try m.newCpu();
            defer m.freeCpu(peer);
            defer jc.invalidateProgress();
            m.code(base, &.{ 0xd2800020, svc });
            m.map(base + 4096, m.paOf(base), 2 | 8);
            try t.expectEqual(4, m.cpu.priv.jit.heat_cluster);
            m.cpu.priv.jit.heat_cluster = @intCast(d.cluster(2));
            peer.priv.jit.heat_cluster = @intCast(d.cluster(4));
            m.cpu.priv.jit.threshold = th;
            peer.priv.jit.threshold = th;
            const a = try m.cpu.lookupIn(tier.Blocks, base);
            a.jx.st = 9;
            jc.saveProgress(m.cpu, a);
            const b = try peer.lookupIn(tier.Blocks, base + 4096);
            try t.expectEqual(a.host, b.host);
            try t.expectEqual(64, b.jx.st);
            try t.expectEqual(.interp, emit.C.ready(peer, b));
            try t.expectEqual(62, b.jx.st);
            peer.priv.jit.heat_tokens = 0;
            b.jx.st = 1;
            try t.expectEqual(.interp, emit.C.ready(peer, b));
            try t.expect(b.jx.st > 64 and peer.priv.jit.compiles == 0);
            std.mem.writeInt(u32, m.at(base)[0..4], 0xd2800040, .little);
            _ = peer.icInvalidate(base + 4096);
            jc.saveProgress(m.cpu, a); // stale CPU cannot resurrect the old record
            const fresh = try peer.lookupIn(tier.Blocks, base + 4096);
            try t.expectEqual(th, fresh.jx.st);
            jc.beginSlice(peer);
            try t.expectEqual(d.burst, peer.priv.jit.heat_tokens);
        }

        test "a64 jit v29 compiled member transfer, VPN and slot invalidation" {
            if (!@hasDecl(jc, "xferHasPage")) return error.SkipZigTest;
            var m = try mach.Machine.init(t.allocator);
            defer m.deinit();
            const st = &m.cpu.priv.jit;
            if (!st.chain) return error.SkipZigTest;
            m.code(base, &.{ 0x91000400, 0xd61f0020 }); // add x0,x0,#1; br x1
            m.code(base + 4096, &.{ 0x91000800, 0xd61f0040 });
            m.regs.x[1] = base + 4096;
            m.regs.x[2] = base;
            m.regs.pc = base;
            st.region_max = 1;
            try t.expectEqual(mach.EV_BUDGET, m.run(400));
            try t.expectEqual(300, m.regs.x[0]);
            try t.expect(st.entries < 20);
            const b = try m.cpu.lookupIn(tier.Blocks, base);
            const set = &st.transfers.xfer[d.xferSet(base)];
            try t.expect(set[0].pc == base or set[1].pc == base);
            try t.expect(jc.xferHasPage(m.cpu, base >> 12));
            jc.drop(m.cpu, b);
            try t.expect(set[0].pc != base and set[1].pc != base);
            m.cpu.flushRange(base + 4096, base + 8192);
            try t.expect(!jc.xferHasPage(m.cpu, base >> 12));
        }

        test "a64 jit v29 early fault before ALU preserves X and NZCV, retry rewrites them" {
            var m = try mach.Machine.init(t.allocator);
            defer m.deinit();
            const data = 0x50000;
            m.code(base, &.{ 0xf9400022, 0xd28000e0, 0xf1001c1f, svc }); // ldr; mov x0,#7; cmp x0,#7
            m.regs.x[0] = 123;
            m.regs.x[1] = data;
            m.regs.nzcv = 0x90000000;
            const b = try m.cpu.lookupIn(tier.Blocks, base);
            var e: emit.Emit = undefined;
            e.v2 = false;
            const ops = emit.ops(m.cpu, b);
            const killed = emit.entryKilled(&e, ops);
            try t.expect(killed.write == 0 and !killed.flags_write);
            const after = emit.entryKilled(&e, ops[1..]);
            try t.expect(after.write & 1 != 0 and after.flags_write);
            try t.expectEqual(mach.EV_FAULT, m.run(16));
            try t.expectEqual(123, m.regs.x[0]);
            try t.expectEqual(0x90000000, m.regs.nzcv);
            try t.expectEqual(base, m.regs.pc);
            m.mapData(data, 1);
            try t.expectEqual(mach.EV_SYSCALL, m.run(16));
            try t.expectEqual(7, m.regs.x[0]);
            try t.expectEqual(0x60000000, m.regs.nzcv);
        }
    };
}
