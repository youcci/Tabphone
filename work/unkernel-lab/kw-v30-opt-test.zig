// SPDX-License-Identifier: GPL-2.0-only
// zig test kw-v30-opt-test.zig in the patched tree. zig build test additionally
// runs Integration against real page tables, decoded blocks and generated Wasm.
const std = @import("std");
const t = std.testing;
const d = @import("src/emu/kwv29_dispatch.zig");
const mem = @import("src/emu/kwv29_mem.zig");

test "v30: 16 copies at offset 0x800 occupy distinct transfer sets" {
    if (!hash_enabled) return error.SkipZigTest;
    var seen: [1024]bool = @splat(false);
    var q: d.Transfers = undefined;
    q.init();
    for (0..16) |i| {
        const pc = 0x1_8800_0800 + (i << 27);
        const set = d.xferSet(pc);
        try t.expect(!seen[set]);
        seen[set] = true;
        q.put(pc, i);
    }
    for (0..16) |i| {
        const pc = 0x1_8800_0800 + (i << 27);
        try t.expectEqual(i, q.xfer[d.xferSet(pc)][0].info);
        q.drop(pc);
        try t.expect(q.xfer[d.xferSet(pc)][0].pc != pc);
    }
}

test "v30: colliding PCs do not inherit narrowing and quiet windows decay" {
    if (comptime !@hasDecl(mem, "Mark")) return error.SkipZigTest;
    var m: mem.Mark = .{};
    const a = 0x1_8840_0800;
    const b = a + (1 << 36);
    try t.expectEqual(mem.markIndex(a), mem.markIndex(b));
    const at = 1 << 42;
    for (1..mem.span_limit) |n| try t.expect(!m.straddled(a, at + n));
    try t.expect(m.straddled(a, at + mem.span_limit));
    try t.expect(m.active(a, at + ((@as(u64, 1) << 14) << 18) - 1));
    try t.expect(!m.active(a, at + ((@as(u64, 1) << 14) << 18)));
    try t.expect(!m.active(b, at + 100));
    try t.expect(!m.straddled(b, at + 101));
    try t.expect(!m.active(a, at + 102));
    for (1..100) |n| try t.expect(!m.straddled(b, at + (n << 18)));
}

test "v30: shared progress, generation, conflicting tag and four-token limit" {
    var p: d.Progress(15) = .{};
    const addr = 0x200000;
    const th = 262144;
    p.save(addr, 2, th, 1);
    try t.expectEqual(65, p.restore(addr, 2, th, 64));
    if (@hasDecl(@TypeOf(p), "installed")) {
        p.installed(addr, 2);
        p.save(addr, 2, th, 100);
        try t.expectEqual(1, p.restore(addr, 2, th, 64));
        try t.expectEqual(th, p.restore(addr ^ 0x20004, 2, th, 64));
        try t.expectEqual(th, p.restore(addr, 3, th, 64));
        p.installed(addr, d.max_gen);
        try t.expectEqual(th, p.restore(addr, d.max_gen, th, 64));
    }
    var tokens: u32 = d.burst;
    for (0..4) |_| try t.expect(d.take(&tokens));
    try t.expect(!d.take(&tokens));
}

pub fn Integration(comptime mach: type, comptime tier: type, comptime kw: type, comptime jc: type, comptime jit: type, comptime leaf: type) type {
    return struct {
        const Cpu = kw.Cpu;
        const base = 0x10000;
        const data = 0x40000;
        const svc = mach.svc0;

        fn target(x: u64, cpu: u64, irq: u64, left: u64) callconv(.c) u64 {
            _ = cpu;
            _ = irq;
            const regs: [*]u64 = @ptrFromInt(@as(usize, @intCast(x)));
            regs[0] += 1;
            return left << 8 | jc.code_syscall;
        }

        test "a64 jit v30: chain hits, promotion, backing ICs, growth, budget, IRQ and SMC" {
            if (comptime !jc.enabled or !@hasDecl(jc, "jitChainOut")) return error.SkipZigTest;
            var m = try mach.Machine.init(t.allocator);
            defer m.deinit();
            const p = m.cpu;
            const st = &p.priv.jit;
            const addr = @intFromPtr(p);
            const x = @intFromPtr(&m.regs.x);
            var irq: u32 = 0;
            var epoch: u64 = 10;
            p.priv.a64.epoch_ptr = @intFromPtr(&epoch);
            p.priv.a64.seen_epoch = epoch;
            const irqp = @intFromPtr(&irq);
            const fnptr: jc.JitFn = @ptrFromInt(st.chain_fn);
            const b = &p.priv.blocks[123];
            const sm = 9 | 31 << 12;
            const info = d.pack(@intFromPtr(b) - addr, 2, sm, @intFromPtr(&target));
            const miss = 5 << 8 | jc.code_done_side;
            const hit = 3 << 8 | jc.code_syscall;
            m.regs.pc = base;
            try t.expectEqual(miss, fnptr(x, addr, irqp, miss));
            st.transfers.put(base, info);
            try t.expectEqual(hit, fnptr(x, addr, irqp, miss));
            try t.expectEqual(@intFromPtr(b), st.cur);
            try t.expectEqual(sm, st.cur_slot);
            st.transfers.put(base + 0x800000, 0);
            try t.expectEqual(hit, fnptr(x, addr, irqp, miss));
            try t.expectEqual(base, st.transfers.xfer[d.xferSet(base)][0].pc);
            st.cur = 0;
            try t.expectEqual(jc.code_done, fnptr(x, addr, irqp, jc.code_done));
            irq = 1;
            try t.expectEqual(miss, fnptr(x, addr, irqp, miss));
            irq = 0;
            epoch += 1;
            try t.expectEqual(miss, fnptr(x, addr, irqp, miss));
            epoch -= 1;
            try t.expectEqual(0, st.cur);
            st.cur_slot = 3;
            st.grow_mult[3] = 1;
            st.grow_threshold = 1;
            try t.expectEqual(miss, fnptr(x, addr, irqp, miss));
            st.grow_mult[3] = 0;
            st.transfers.clear();
            const entry: jc.ChainEntry = .{ .pc = base, .epoch = st.chain_epoch, .info = info, .slot = 9, .sgen = st.slot_gen[9], .ninsn = 2 };
            st.slot_ic[3] = entry;
            try t.expectEqual(hit, fnptr(x, addr, irqp, miss));
            st.chain_cache[((base >> 2) ^ (base >> 14)) & (jc.chain_cache_n - 1)] = entry;
            try t.expectEqual(hit, fnptr(x, addr, irqp, miss));
            jc.bumpSlotGen(p, 9);
            try t.expectEqual(miss, fnptr(x, addr, irqp, miss));
            st.transfers.put(base, info);
            jc.invalidateChain(p);
            try t.expectEqual(miss, fnptr(x, addr, irqp, miss));
            try t.expectEqual(4, m.regs.x[0]);
        }

        fn clean(m: *mach.Machine, va: u64) !void {
            // Previous tests may have used this allocation for code. The
            // global decoded-page filter is monotonic across machine resets.
            while (m.next < m.mem.len) {
                const pa = m.frame();
                if (m.cpu.hasGlobalCodePage(@intFromPtr(m.bytes(pa).ptr))) continue;
                m.map(va, pa, 2 | 4);
                return;
            }
            return error.NoCleanPage;
        }

        test "a64 jit v30: write refill requires dirty, aligned, ordinary unmarked writable RAM" {
            if (comptime !@hasDecl(Cpu, "jitWriteFill")) return error.SkipZigTest;
            var m = try mach.Machine.init(t.allocator);
            defer m.deinit();
            try clean(&m, data);
            const cpu = @intFromPtr(m.cpu);
            const pa = m.paOf(data);
            const host = @intFromPtr(m.at(data).ptr);
            for ([_]u64{ 1, 2, 4, 8, 16, 24, 32, 48 }) |size| {
                m.cpu.flushAll();
                try t.expectEqual(host + 16, Cpu.jitWriteFill(0, cpu, data + 16, size));
                try t.expectEqual(host + 16, m.cpu.writeFast(data + 16, 8).?);
                try t.expectEqual(host + 16, m.cpu.readFast(data + 16, 8).?);
            }
            for ([_]u64{ data + 4092, data + 4096, ~@as(u64, 0) - 3 }) |va|
                try t.expectEqual(0, Cpu.jitWriteFill(0, cpu, va, 8));
            for ([_]u64{ 0, 4097, mem.may_split | 8 }) |size|
                try t.expectEqual(0, Cpu.jitWriteFill(0, cpu, data, size));
            for ([_]u64{ 2, 4, 2 | 4 | 8, 2 | 4 | 256 }) |prot| {
                m.map(data, pa, prot);
                try t.expectEqual(0, Cpu.jitWriteFill(0, cpu, data, 8));
                try t.expect(m.cpu.writeFast(data, 8) == null);
            }
            m.map(data, pa, 2 | 4);
            m.slot(data).* &= ~@as(u64, 128); // the kernel handles first dirty
            try t.expectEqual(0, Cpu.jitWriteFill(0, cpu, data, 8));
            try t.expectEqual(0, m.slot(data).* & 128);
            m.map(data, pa, 2 | 4);
            m.cpu.markCode(host, 1);
            try t.expectEqual(0, Cpu.jitWriteFill(0, cpu, data + 512, 8));
            try clean(&m, data);
            Cpu.noteGlobalCodePage(@intFromPtr(m.at(data).ptr));
            try t.expectEqual(0, Cpu.jitWriteFill(0, cpu, data, 8));
            try t.expect(m.cpu.writeFast(data, 8) == null);
        }

        test "a64 jit v30: compiled cold store runs on, CoW and page straddle replay the precise PC" {
            if (comptime !jc.enabled or !@hasDecl(Cpu, "jitWriteFill")) return error.SkipZigTest;
            var m = try mach.Machine.init(t.allocator);
            defer m.deinit();
            m.code(base, &.{ 0x91000442, 0xf9000001, 0x91000463, svc }); // add; str x1,[x0]; add; svc
            try clean(&m, data);
            const pa = m.paOf(data);
            m.regs.x[0] = data;
            m.regs.x[1] = 0x1234;
            const st = &m.cpu.priv.jit;
            try t.expectEqual(mach.EV_SYSCALL, m.run(20));
            try t.expect(st.compiles > 0);
            if (jc.table_ok) try t.expectEqual(0, st.handbacks);
            try t.expectEqual(0x1234, std.mem.readInt(u64, m.at(data)[0..8], .little));
            for ([_]u64{ data, data + 4092 }) |va| {
                m.map(data, pa, if (va == data) 2 else 2 | 4);
                m.regs.pc = base;
                m.regs.x[0] = va;
                const count = m.cpu.icount;
                try t.expectEqual(mach.EV_FAULT, m.run(20));
                try t.expectEqual(base + 4, m.regs.pc);
                try t.expectEqual(count + 1, m.cpu.icount);
                try t.expectEqual(if (va == data) @as(u64, data) else data + 4096, m.cpu.ev.addr);
                try t.expectEqual(1, m.regs.x[3]);
                try t.expectEqual(0, std.mem.readInt(u32, m.at(data + 4092)[0..4], .little));
            }
        }

        fn codeSize(bytes: []const u8) !usize {
            var r = @import("src/emu/kwv27.zig").Reader{ .bytes = bytes, .pos = 8 };
            while (r.pos < bytes.len) {
                const id = try r.byte();
                const len = try r.uint();
                if (id == 10) return len;
                _ = try r.take(len);
            }
            return error.NoCode;
        }

        test "a64 jit v30: closed ADD RET is compact and CPU allocation is unchanged" {
            try t.expectEqual(24 << 20, kw.cpu_size);
            try t.expect(@sizeOf(Cpu) <= kw.cpu_size);
            if (comptime !jc.enabled or !@hasDecl(jc, "jitChainOut")) return error.SkipZigTest;
            var m = try mach.Machine.init(t.allocator);
            defer m.deinit();
            m.code(base, &.{ 0x91000400, 0xd65f03c0 });
            const b = try m.cpu.lookupIn(tier.Blocks, base);
            const st = &m.cpu.priv.jit;
            st.caps = jc.cap_available | jc.cap_table | jc.cap_mem32 | jc.cap_shared | jc.cap_simd | jc.cap_tail | jc.cap_chain;
            st.chain = true;
            var limit: usize = b.n;
            const size = try jit.C.emitModuleEx(m.cpu, b, null, &limit, true);
            const code = try codeSize(st.buf[0..size]);
            std.debug.print("v30 CPU allocation {d}, used {d}, ADD RET code {d}, module {d}\n", .{ kw.cpu_size, @sizeOf(Cpu), code, size });
            try t.expect(code * 100 <= 521 * 55);
        }

        test "a64 jit v30: 48-bit exit PCs keep the precise fault instruction" {
            const high = 0x7777_1234_0000;
            var p = try leaf.Pair.init(4 << 20);
            defer p.deinit();
            var words: [17]u32 = undefined;
            for (0..16) |i| words[i] = 0xf9400014 | @as(u32, @intCast(i)) << 5; // ldr x20,[xN]
            words[16] = svc;
            p.code(high, &words);
            for (0..17) |i| {
                for (&p.m) |*m| {
                    for (0..16) |r| m.regs.x[r] = if (i == r) 0 else data;
                }
                p.go(high);
                const ev = try p.run(100);
                if (i == 16) {
                    try t.expectEqual(mach.EV_SYSCALL, ev);
                } else {
                    try t.expectEqual(mach.EV_FAULT, ev);
                    try t.expectEqual(high + i * 4, p.m[0].regs.pc);
                }
            }
        }

        test "a64 jit v30: objc first, backward, wrap, full and empty caches in lockstep" {
            if (comptime !@hasDecl(tier.objc, "jitObjc")) return error.SkipZigTest;
            var p = try leaf.Pair.init(4 << 20);
            defer p.deinit();
            leaf.objcCode(&p, 20);
            const home = leaf.home + 0x40;
            // Each pair of initial and final buckets, including several
            // probes after wrapping. The full-table and empty misses follow.
            for (0..4) |first| for (0..6) |at| {
                var w = leaf.World.usual();
                w.sel = 0x1_e800_0000 + first;
                for (0..4) |j| {
                    w.buckets[j * 2] = leaf.method;
                    w.buckets[j * 2 + 1] = if (j == at) w.sel else if (at == 5 and j == first) 0 else 0x777 + j;
                }
                const extra = ((first + 4 - at % 4) % 4) * 6 + @as(usize, if (first < at) 2 else 0);
                for ([_]u64{ 1000, 25 + extra, 26 + extra, 27 + extra }) |budget| {
                    w.put(&p, 20);
                    p.go(home);
                    while (try p.run(budget) == mach.EV_BUDGET) {}
                    if (at < 4) {
                        try t.expectEqual(if (at > first) leaf.heap + 0x400 + 16 * first else first, p.m[0].regs.x[12]);
                        try t.expectEqual(leaf.heap + 0x400 + 16 * at - 16, p.m[0].regs.x[13]);
                    }
                }
            };
            for ([_]u64{ 0, 1 << 63 | leaf.heap }) |obj| {
                var w = leaf.World.usual();
                w.obj = obj;
                w.put(&p, 20);
                p.go(home);
                while (try p.run(100) == mach.EV_BUDGET) {}
            }
        }

        test "a64 jit v30: exact wrapped budget and transactional retain/release" {
            if (comptime !@hasDecl(tier.objc, "jitObjc")) return error.SkipZigTest;
            var p = try leaf.Pair.init(4 << 20);
            defer p.deinit();
            leaf.objcCode(&p, 20);
            var w = leaf.World.usual();
            w.sel = 0x1_e800_0000;
            w.buckets[1] = 1;
            w.buckets[7] = w.sel;
            w.put(&p, 20);
            const m = &p.m[0];
            const x = @intFromPtr(&m.regs.x);
            const cpu = @intFromPtr(m.cpu);
            try m.cpu.probe(w.obj, .read);
            try m.cpu.probe(w.obj, .write);
            const saved = m.regs;
            const fail = std.math.maxInt(u64);
            try t.expectEqual(fail, tier.objc.jitObjc(x, cpu, 1, 7));
            try t.expectEqualDeep(saved, m.regs);
            try t.expectEqual(0, tier.objc.jitObjc(x, cpu, 1, 8));
            try t.expectEqual(leaf.heap + 0x400, m.regs.x[12]);
            try t.expectEqual(leaf.heap + 0x420, m.regs.x[13]);
            const obj = m.at(w.obj)[0..8];
            const old = std.mem.readInt(u64, obj, .little);
            try t.expectEqual(5, tier.objc.jitObjc(x, cpu, 20 << 2 | 2, 5));
            try t.expectEqual(old + (1 << 56), std.mem.readInt(u64, obj, .little));
            try t.expectEqual(5, tier.objc.jitObjc(x, cpu, 20 << 2 | 3, 5));
            try t.expectEqual(old, std.mem.readInt(u64, obj, .little));
            for ([_]u64{ 1, 0xff }) |count| {
                const isa = count << 56 | w.class | 1;
                std.mem.writeInt(u64, obj, isa, .little);
                const before = m.regs;
                const which: u64 = if (count == 1) 3 else 2;
                try t.expectEqual(fail, tier.objc.jitObjc(x, cpu, 20 << 2 | which, 5));
                try t.expectEqual(isa, std.mem.readInt(u64, obj, .little));
                try t.expectEqualDeep(before, m.regs);
            }
        }

        test "a64 jit v30: sibling compile marker consumes the slice cap and expires on IC IVAU" {
            if (comptime !jc.enabled or !@hasDecl(d.Progress(15), "installed")) return error.SkipZigTest;
            var m = try mach.Machine.init(t.allocator);
            defer m.deinit();
            const peer = try m.newCpu();
            defer m.freeCpu(peer);
            defer jc.invalidateProgress();
            m.code(base, &.{ 0x91000400, svc });
            m.cpu.priv.jit.heat_cluster = @intCast(d.cluster(2));
            peer.priv.jit.heat_cluster = @intCast(d.cluster(3));
            peer.priv.jit.threshold = 262144;
            try t.expectEqual(mach.EV_SYSCALL, m.run(20));
            const b = try peer.lookupIn(tier.Blocks, base);
            try t.expectEqual(1, b.jx.st);
            try t.expect(b.flags & jc.restored != 0);
            peer.priv.jit.heat_tokens = 0;
            try t.expectEqual(.interp, jit.C.ready(peer, b));
            try t.expectEqual(0, peer.priv.jit.compiles);
            jc.beginSlice(peer);
            try t.expectEqual(4, peer.priv.jit.heat_tokens);
            // Unchanged op bytes can be revalidated without a new decode.
            // A stale local marker must still fail at ready().
            b.jx.st = 1;
            _ = peer.icInvalidate(base);
            try t.expectEqual(.interp, jit.C.ready(peer, b));
            try t.expectEqual(4, peer.priv.jit.heat_tokens);
            try t.expectEqual(peer.priv.jit.threshold, b.jx.st);
            std.mem.writeInt(u32, m.at(base)[0..4], 0x91000800, .little);
            _ = peer.icInvalidate(base);
            const fresh = try peer.lookupIn(tier.Blocks, base);
            try t.expectEqual(peer.priv.jit.threshold, fresh.jx.st);
        }
    };
}

const hash_enabled = true;
