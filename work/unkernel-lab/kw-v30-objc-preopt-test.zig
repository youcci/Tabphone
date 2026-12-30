// SPDX-License-Identifier: GPL-2.0-only
// zig test kw-v30-objc-preopt-test.zig for the encoding and arithmetic tests.
// zig build test additionally runs the decoded interpreter and generated Wasm
// against the instruction-at-a-time reference in kw-v27-leaf-test.Pair.
const std = @import("std");
const t = std.testing;
const ext = @import("src/a64/objc26.zig");

fn adrp(rd: u32, pc: u64, va: u64) u32 {
    const p: u32 = @truncate((va >> 12) -% (pc >> 12));
    return 0x90000000 | (p & 3) << 29 | (p >> 2 & 0x7ffff) << 5 | rd;
}

test "v30 2A: only the four address immediates may differ in the 39 words" {
    const words = [_]u32{
        0x927fd56a, 0xd503201f, 0xd0269fa9, 0x9121c129, 0xcb09002c,
        0xd377fd71, 0x1ad12589, 0xd37cfd71, 0xd28fffeb, 0x9ad1256b,
        0x8a0b0129, 0xf8697951, 0xeb51999f, 0x54000081, 0x937e9631,
        0xcb110211, 0xd61f0220, 0xf85f0149, 0x8b090210, 0x17ffffd4,
        0x540001a0, 0x9240080a, 0x9377fc0b, 0xf1001d5f, 0x9a8a016c,
        0xd01c0c0a, 0xf9417d4a, 0x8b0c0d4a, 0xf940014e, 0xaa0e03f0,
        0xf2f1f3aa, 0xd503201f, 0x17ffffc6, 0xd2800001, 0x2f00e400,
        0x2f00e401, 0x2f00e402, 0x2f00e403, 0xd65f03c0,
    };
    for (words, 0..) |w, i| {
        const off = 0x84 + 4 * i;
        try t.expect(ext.matches(off, w));
        for (0..32) |b| {
            const movable = switch (off) {
                0x8c, 0xe8 => (b >= 5 and b <= 23) or b == 29 or b == 30,
                0x90, 0xec => b >= 10 and b <= 21,
                else => false,
            };
            try t.expectEqual(movable, ext.matches(off, w ^ (@as(u32, 1) << @intCast(b))));
        }
    }
}

test "v30 2A: signed ADRP pages, ADD and scaled LDR" {
    const pc = 0x2_1234_5f80;
    for ([_]i64{ -0x100000, -17, -1, 0, 1, 2, 3, 0x7ffff }) |delta| {
        const page: u64 = @intCast(@as(i64, pc & ~@as(u64, 4095)) + delta * 4096);
        try t.expectEqual(page + 0xfff, ext.address(pc, adrp(9, pc, page), 0x913ffd29, 0));
        try t.expectEqual(page + 0x7ff8, ext.address(pc, adrp(10, pc, page), 0xf97ffd4a, 3));
    }
}

test "v30 2A: signed 38-bit IMP deltas, signed tags, unsigned W-register hashing" {
    for ([_]i64{ -(1 << 37), -198, -1, 0, 1, (1 << 37) - 1 }) |words| {
        const entry = 0x1234 << 38 | (@as(u64, @bitCast(words)) & ((1 << 38) - 1));
        try t.expectEqual(@as(u64, 16) -% @as(u64, @bitCast(words * 4)), ext.imp(16, entry));
    }
    for (0..7) |n| try t.expectEqual(n, ext.tag(@as(u64, 1 << 63) | n));
    for (0..256) |n| try t.expectEqual(@as(u64, 0) -% (256 - n), ext.tag((@as(u64, 256) + n) << 55 | 7));
    for (0..16) |size| for (0..32) |shift| {
        const cache = (@as(u64, size) << 60) | (@as(u64, shift) << 55) | 1;
        const mask = (@as(u64, 1) << @intCast(15 - size)) - 1;
        try t.expectEqual(mask & (@as(u64, 0x8123abcd) >> @intCast(shift)), ext.index(0xffffffff8123abcd, cache));
    };
}

pub fn Integration(comptime mach: type, comptime tier: type, comptime kw: type, comptime jc: type, comptime leaf: type) type {
    return struct {
        const ops = @import("src/a64/ops.zig");
        const c = @import("src/a64/common.zig");
        const opexec = @import("src/a64/opexec.zig");
        const Pair = leaf.Pair;
        const msg = leaf.leaf + leaf.send_at;
        const heap = leaf.heap;
        const home = leaf.home + 0x100;
        const sel_base = 0x1f078;
        const table_ptr = heap + 0xa0;
        const table = heap + 0xc00;
        const cls = heap + 0x100;
        const super = heap + 0x180;
        const buckets = heap + 0x400;
        const other = heap + 0x600;
        const off = 0x150;
        const sel = sel_base + off;
        const cache_bits = 12 << 60 | 4 << 55 | 1;
        const tag: u64 = (1 << 63) | 3;
        const extended: u64 = 0xff80_0000_0000_0007; // tag -1

        fn setup(p: *Pair) void {
            leaf.objcCode(p, 20);
            var tail = ext.tail;
            tail[2] = adrp(9, msg + 0x8c, sel_base);
            tail[3] |= (sel_base & 4095) << 10;
            tail[25] = adrp(10, msg + 0xe8, table_ptr);
            tail[26] |= (table_ptr & 4095) << 7;
            p.put(msg + 0x84, &tail);
            // Dirty locals must survive when only a subset is written.
            p.put(home, &.{ 0xd2800551, 0xd280066d, 0x4f03e7e0, leaf.bl(home + 12, msg), mach.svc0 });
            p.put(leaf.leaf + 0x1268, &.{0xd65f03c0});
            p.put(leaf.leaf + 0x1954, &.{0xd65f03c0});
            for ([_]usize{ leaf.retain_at, leaf.release_at }, 0..) |dest, i| {
                const addr = home + 0x40 + i * 0x40;
                p.put(addr, &.{ 0xd2800441, 0xd2800770, 0xd2800551, leaf.bl(addr + 12, leaf.leaf + dest), mach.svc0 });
            }
        }

        fn initRegs(p: *Pair, obj: u64) void {
            for (&p.m) |*m| {
                for (&m.regs.x, 0..) |*x, i| x.* = 0x1234567800000000 + i;
                for (&m.regs.v, 0..) |*v, i| v.* = ~@as(u128, i);
                m.regs.x[0] = obj;
                m.regs.x[1] = sel;
                m.regs.x[20] = obj;
                m.regs.nzcv = 0x90000000;
                m.regs.fpcr = c.FPCR_DN;
                m.regs.fpsr = c.FPSR_IXC;
            }
        }

        const Route = enum { direct, inherited, dynamic, cycle, fault };

        fn prepare(p: *Pair, obj: u64, route: Route) !void {
            initRegs(p, obj);
            for (&p.m) |*m| {
                const put = leaf.World.words;
                put(m, heap + 8, &.{cls | 1 | (5 << 56)});
                put(m, cls + 16, &.{buckets | cache_bits});
                put(m, table_ptr, &.{table});
                put(m, table + 24, &.{cls});
                put(m, table - 8, &.{cls});
                put(m, buckets - 16, &.{if (route == .cycle) 0 else super - cls});
                put(m, buckets + 40, &.{if (route == .direct) off << 38 | (cls - leaf.method) / 4 else 0});
                put(m, super + 16, &.{switch (route) {
                    .dynamic => other,
                    .fault => heap + 0x3000 | cache_bits,
                    else => other | cache_bits,
                }});
                put(m, other + 40, &.{off << 38 | (super - leaf.method) / 4});
                put(m, other, &.{ leaf.method, sel });
                try m.cpu.probe(heap, .read);
            }
        }

        fn marked(p: *Pair, pc: u64) ![*]const ops.Op {
            const cpu = p.m[0].cpu;
            const b = leaf.blockAt(cpu, pc) orelse return error.MissingBlock;
            const o = cpu.opArena(ops.Op) + cpu.opIndex(b.op) + 3;
            try t.expectEqual(ops.H.b_far, o[0].h);
            try t.expect(o[2].c != 0);
            return o;
        }

        test "a64 jit v30 2A: tagged and ordinary preopt, inherited caches and nil RET in lockstep" {
            if (comptime !ext.preopt) return error.SkipZigTest;
            var p = try Pair.init(4 << 20);
            defer p.deinit();
            setup(&p);
            for (0..16) |_| {
                try prepare(&p, heap + 8, .direct);
                p.go(home);
                try t.expectEqual(mach.EV_SYSCALL, try p.run(200));
            }
            const m = &p.m[0];
            const o = try marked(&p, home);
            try t.expectEqual(sel_base, o[7].imm);
            try t.expectEqual(table_ptr, o[21].imm);
            const mask = kw.chunkMask(leaf.send_at + 0x84, 0x9c);
            try t.expect(m.cpu.leaves(leaf.blockAt(m.cpu, home).?)[0].mask & mask == mask);
            try t.expect(leaf.hot(m.cpu, home));
            for ([_]u64{ 0, heap + 8, tag, extended }) |obj| for ([_]Route{ .direct, .inherited, .dynamic }) |route| {
                const cost: u64 = if (obj == 0) 9 else @as(u64, switch (route) {
                    .direct => 27,
                    .inherited => 46,
                    .dynamic => 40,
                    else => unreachable,
                }) + @as(u64, if (obj == heap + 8) 0 else 8);
                const total = 4 + cost + @as(u64, if (obj == 0) 1 else 2);
                for ([_]u64{ 200, total - 2, total - 1, total, 5, 25 }) |budget| {
                    errdefer std.debug.print("obj={x} route={s} budget={d}\n", .{ obj, @tagName(route), budget });
                    try prepare(&p, obj, route);
                    p.go(home);
                    const start = m.cpu.icount;
                    while (try p.run(budget) == mach.EV_BUDGET) {}
                    try t.expectEqual(total, m.cpu.icount - start);
                    try t.expectEqual(0x60000000, m.regs.nzcv);
                    try t.expectEqual(home + 20, m.regs.pc);
                    if (obj == 0) {
                        try t.expectEqual(0x2a, m.regs.x[17]);
                        try t.expectEqual(0, m.regs.x[1]);
                        for (m.regs.v[0..4]) |v| try t.expectEqual(0, v);
                    } else {
                        try t.expectEqual(leaf.method, m.regs.x[17]);
                        try t.expectEqual(cls, m.regs.x[15]);
                        try t.expectEqual(if (route == .direct) @as(u64, cls) else super, m.regs.x[16]);
                    }
                }
            };
        }

        test "a64 tier v30 2A: cold TLB, cyclic misses, short budgets and SMC revalidation" {
            if (comptime !ext.preopt) return error.SkipZigTest;
            var p = try Pair.init(4 << 20);
            defer p.deinit();
            setup(&p);
            const m = &p.m[0];
            for (0..6) |_| {
                try prepare(&p, heap + 8, .direct);
                p.go(home);
                try t.expectEqual(mach.EV_SYSCALL, try p.run(200));
            }
            const o = try marked(&p, home);
            for ([_]Route{ .cycle, .fault, .direct, .inherited }) |route| {
                try prepare(&p, extended, route);
                const before = m.regs;
                const need: u64 = if (route == .direct) 14 else 33;
                const x = @as([*]u64, @ptrCast(&m.regs.x));
                try t.expectEqual(0, tier.objc.run(m.cpu, x, o, need - 1));
                try t.expectEqualDeep(before, m.regs);
                if (route == .cycle or route == .fault) {
                    try t.expectEqual(0, tier.objc.run(m.cpu, x, o, 200));
                    try t.expectEqualDeep(before, m.regs);
                } else {
                    try t.expectEqual(need, tier.objc.run(m.cpu, x, o, need) >> 8);
                    m.regs = before;
                }
                m.cpu.flushAll();
                try t.expectEqual(0, tier.objc.run(m.cpu, x, o, 200));
                try t.expectEqualDeep(before, m.regs);
            }
            const page = @intFromPtr(m.at(leaf.leaf).ptr);
            for (0..ext.tail.len) |i| {
                const w = m.at(msg + 0x84 + i * 4)[0..4];
                const old = std.mem.readInt(u32, w, .little);
                std.mem.writeInt(u32, w, old ^ (if (i == 3 or i == 26) @as(u32, 1024) else 32), .little);
                try t.expect(!tier.objc.current(o, leaf.leaf, page));
                std.mem.writeInt(u32, w, old, .little);
                try t.expect(tier.objc.current(o, leaf.leaf, page));
            }
        }

        test "a64 jit v30 2A: RC returns, readonly immortals, CAS, side table and previous-page SMC" {
            if (comptime !ext.rc) return error.SkipZigTest;
            var p = try Pair.init(4 << 20);
            defer p.deinit();
            setup(&p);
            const m = &p.m[0];
            const obj = heap + 8;
            const immortal = cls | 1;
            const normal = immortal | 5 << 56;
            for ([_]u64{ 0x1268, 0x1954 }, 0..) |dest, i| {
                const addr = home + 0x40 + i * 0x40;
                for (0..20) |k| {
                    const value: u64 = switch (k % 5) {
                        1 => 0,
                        2 => tag,
                        else => obj,
                    };
                    const isa: u64 = switch (k % 5) {
                        3 => immortal,
                        4 => if (i == 1) immortal | 1 << 55 else immortal | 0xff << 56,
                        else => normal,
                    };
                    initRegs(&p, value);
                    for (&p.m) |*machine| {
                        leaf.World.words(machine, obj, &.{isa});
                        leaf.World.words(machine, cls + 0x20, &.{4});
                        machine.map(heap, machine.paOf(heap), if (isa == immortal) 2 else 6);
                        try machine.cpu.probe(heap, .read);
                        if (isa != immortal) try machine.cpu.probe(heap, .write);
                    }
                    p.go(addr);
                    const start = m.cpu.icount;
                    const budget: u64 = if (k >= 15) 7 else 200;
                    while (try p.run(budget) == mach.EV_BUDGET) {}
                    if (k % 5 == 4) continue;
                    const cost: u64 = if (value != obj) 3 else if (isa == immortal) 10 else if (i == 0) 17 else 20;
                    try t.expectEqual(cost + 5, m.cpu.icount - start);
                    try t.expectEqual(value, m.regs.x[0]);
                    try t.expectEqual(@as(u32, if (value == 0) 0x40000000 else if (value == tag) 0x80000000 else if (isa == immortal) 0 else 0x60000000), m.regs.nzcv);
                    if (isa == immortal) {
                        try t.expectEqual(isa, m.regs.x[16]);
                        try t.expectEqual(0, m.regs.x[17]);
                        if (i == 1) try t.expectEqual(cls, m.regs.x[2]);
                    }
                }
                const o = try marked(&p, addr);
                try t.expectEqual(3, o[2].c);
                const leaves = m.cpu.leaves(leaf.blockAt(m.cpu, addr).?);
                try t.expectEqual(1 + i, leaves.len);
                const page = leaf.leaf + 4096;
                try t.expect(leaves[leaves.len - 1].mask & kw.chunkMask(dest & 4095, 4) != 0);
                // Replace the previous/same-page RET through its writable alias.
                for (&p.m) |*machine| {
                    machine.regs.x[0] = 0x30000 + dest;
                    machine.regs.x[1] = mach.svc0;
                }
                p.go(0x50000);
                try t.expectEqual(mach.EV_SYSCALL, try p.run(100));
                try t.expect(!tier.objc.current(o, page, @intFromPtr(m.at(page).ptr)));
                initRegs(&p, 0);
                p.go(addr);
                try t.expectEqual(mach.EV_SYSCALL, try p.run(100));
                try t.expectEqual(leaf.leaf + dest + 4, m.regs.pc);
            }
        }

        test "a64 jit v30 2A: FP16 compare and indexed FMA, S/D cancellation, specials and flags" {
            if (comptime !ext.fp) return error.SkipZigTest;
            var p = try Pair.init(4 << 20);
            defer p.deinit();
            const cases = [_]u32{
                0x1ee02008, 0x1ee12000, 0x1ee12010, 0x1e612802, 0x1e611802,
                0x0f011002, 0x0f111002, 0x0f211002, 0x0f311002, 0x4f315802,
                0x0f811002, 0x4fa11802, 0x4fc11002, 0x0fa15802, 0x4fc15802,
                0x4ea1cc02, 0x4ee1cc02,
            };
            p.code(leaf.home, &.{mach.svc0});
            for (cases, 0..) |word, i| {
                const pc = home + 8 * i;
                p.put(pc, &.{ word, mach.svc0 });
                const half = word >> 24 == 0x1e and word & 0x00c00000 == 0x00c00000;
                const sub = word & 0x4000 != 0 or word & 0xff20fc00 == 0x4e20cc00;
                const one: u128 = if (half or (word & 0x0f800000 == 0x0f000000)) 0x3c00_3c00_3c00_3c00 else if (word & 0x400000 != 0) 0x3ff0000000000000 else 0x3f8000003f800000;
                const sign: u128 = if (one == 0x3c003c003c003c00) 0x8000800080008000 else if (one == 0x3ff0000000000000) 0x8000000000000000 else 0x8000000080000000;
                const repeat: u128 = (1 << 64) | 1;
                for ([_]u32{ 0, c.FPCR_FZ16, c.FPCR_FZ, c.FPCR_DN, 1 << c.FPCR_RMODE_SHIFT, 2 << c.FPCR_RMODE_SHIFT, 3 << c.FPCR_RMODE_SHIFT }) |control| {
                    for ([_]u128{ one, 0, sign, 1, 0x7c00, 0x7d13, 0x7e19, 0x7fc00000, 0x7f800001, 0x7ff0000000000000, 0x7ff8000012345678, 0x7ff0000000000001, 0xffffffffffffffff }) |value| {
                        for ([_]u32{ 0, c.FPSR_IXC }) |status| {
                            for (&p.m) |*m| {
                                m.regs.fpcr = control;
                                m.regs.fpsr = status;
                                m.regs.v[0] = value * repeat;
                                m.regs.v[1] = one * repeat;
                                m.regs.v[2] = (if (sub) one else one | sign) * repeat;
                            }
                            p.go(pc);
                            opexec.fp_calls = 0;
                            errdefer std.debug.print("word={x} fpcr={x} fpsr={x} value={x}\n", .{ word, control, status, value });
                            try t.expectEqual(mach.EV_SYSCALL, try p.run(20));
                            // QEMU -cpu max flushes half subnormal inputs to
                            // signed zero under FZ16 without raising IDC.
                            if (control == c.FPCR_FZ16 and one == 0x3c003c003c003c00 and value == 1) {
                                try t.expectEqual(status, p.m[0].regs.fpsr);
                                if (word == 0x1ee02008) try t.expectEqual(c.Z | c.C, p.m[0].regs.nzcv);
                            }
                            const special = (word == 0x1e612802 or word == 0x1e611802) and (value == 0x7ff0000000000000 or value == 0x7ff8000012345678);
                            if (jc.enabled and jc.fma_ok and control == 0 and status != 0 and (value == one or special)) try t.expectEqual(0, opexec.fp_calls);
                        }
                    }
                }
            }
        }
    };
}
