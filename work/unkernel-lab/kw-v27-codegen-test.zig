// SPDX-License-Identifier: GPL-2.0-only
// In each patched tree: zig test kw-v27-codegen-test.zig, then zig build
// test -Dkwemu-jit=true -Dkwemu-jit-threshold=262144. The latter runs
// Integration in all six real wasm64 JIT configurations, plus a64-test.mjs
// (all 11 guests in 9 modes including wasm32 and lockstep with QEMU).
const std = @import("std");
const t = std.testing;
const cg = @import("src/emu/kwv27.zig");
const Reader = cg.Reader;

test "v27: skip immediate bytes that look like local and branch opcodes" {
    const data = [_]u8{
        0x02, 0x40, 0x0e, 2,    0x20, 0x21, 0x22, 0x11, 0x20, 0x21, 0x13, 0x22, 0,
        0x42, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0,    0x43, 0x20,
        0x21, 0x22, 0x04, 0x44, 0x20, 0x21, 0x22, 4,    13,   0x20, 0x21, 0x22, 0xfe,
        0x4e, 3,    0xa0, 0x22, 0xfc, 0x15, 0xfc, 0x16, 0xfd, 0x85, 2,    0xfd, 0x54,
        0,    0x20, 4,    0xfd, 0x1e, 1,    0x1c, 1,    0x7b, 0xfd, 0x0d, 0,    1,
        2,    3,    4,    5,    6,    7,    8,    9,    10,   11,   12,   13,   14,
        15,   0xfd, 12,   0x20, 0x21, 0x22, 4,    0x20, 0x21, 0x22, 4,    0x20, 0x21,
        0x22, 4,    0x20, 0x21, 0x22, 4,    0x22, 0x98, 1,    0x0b,
    };
    var r = Reader{ .bytes = &data };
    for ([_]u8{ 2, 14, 17, 19, 66, 67, 68, 254, 252, 252, 253, 253, 253, 28, 253, 253, 34, 11 }) |op|
        try t.expectEqual(op, try r.instruction());
    try t.expectEqual(152, r.local);
    try t.expectEqual(data.len, r.pos);
    for ([_][]const u8{
        &.{0xff},         &.{ 0xfd, 0xff, 0x01, 0xff }, &.{ 0xfd, 0x80, 2 },                    &.{ 0xfe, 0x0f },
        &.{ 0xfc, 0x55 }, &.{ 0x20, 0x80 },             &.{ 0x20, 0xff, 0xff, 0xff, 0xff, 16 }, &.{ 0x0e, 2, 1, 2 },
        &.{ 0x42, 0x80 }, &.{ 0xfd, 12, 0 },
    }) |bytes| {
        var bad = Reader{ .bytes = bytes };
        while (bad.pos < bytes.len) {
            _ = bad.instruction() catch break;
        } else return error.AcceptedMalformedInstruction;
    }
}

test "v27: an unsupported final body leaves the entire input untouched" {
    // Two padded v26 bodies. A legal first function with a hole, and
    // an unknown opcode or out-of-range local in the last one.
    const raw = [_]u8{
        10,   0x9f, 0x80, 0x80, 0x80, 0,    2,
        0x90, 0x80, 0x80, 0x80, 0,    1,    0xd2,
        0x80, 0x80, 0x80, 0,    0x7e, 0x20, 0,
        0x21, 85,   0x20, 85,   0x1a, 0x01, 0x0b,
        0x84, 0x80, 0x80, 0x80, 0,    0,    0xff,
        5,    0x0b,
    };
    for ([_]u8{ 0xff, 0x20, 0xfd }) |op| {
        var buf = raw;
        buf[buf.len - 3] = op;
        const before = buf;
        var hints: cg.Hints = .{};
        try t.expectEqual(buf.len, cg.finish(&buf, buf.len, 0, &hints, buf.len));
        try t.expectEqualSlices(u8, &before, &buf);
    }
}

const Metrics = struct {
    locals: usize = 0,
    used: usize = 0,
    vectors: usize = 0,
    words: usize = 0,
    eq: usize = 0,
    likely: usize = 0,
    unlikely: usize = 0,
    funcs: usize = 0,
    custom: usize = 0,
    code: usize = 0,
};

// Cross-check the section framing, function numbers and sorted offsets
// against instruction boundaries, not just a matching byte in an immediate.
fn inspect(bytes: []const u8) !Metrics {
    var m: Metrics = .{};
    var r = Reader{ .bytes = bytes, .pos = 8 };
    var annotations = Reader{ .bytes = &.{} };
    var remaining: u32 = 0;
    var index: u32 = 0;
    while (r.pos < bytes.len) {
        const start = r.pos;
        const id = try r.byte();
        const section = try r.take(try r.uint());
        if (id == 0) {
            try t.expect(m.custom == 0 and m.code == 0 and cg.hints);
            m.custom = start;
            annotations = .{ .bytes = section };
            try t.expectEqualStrings("metadata.code.branch_hint", try annotations.take(try annotations.uint()));
            remaining = try annotations.uint();
            try t.expect(remaining != 0);
            index = try annotations.uint();
        }
        if (id != 10) continue;
        m.code = start;
        var code = Reader{ .bytes = section };
        m.funcs = try code.uint();
        for (0..m.funcs) |i| {
            const body = try code.take(try code.uint());
            var f = Reader{ .bytes = body };
            var refs: [192]bool = @splat(false);
            var declared: usize = 0;
            for (0..try f.uint()) |_| {
                const n = try f.uint();
                if (cg.dense) try t.expect(n != 0);
                declared += n;
                switch (try f.byte()) {
                    0x7e => {},
                    0x7b => m.vectors += n,
                    0x7f => m.words += n,
                    else => return error.BadLocalType,
                }
            }
            var count: u32 = 0;
            if (remaining > 0 and index == i) {
                count = try annotations.uint();
                try t.expect(count > 0);
                remaining -= 1;
            }
            var at = if (count > 0) try annotations.uint() else body.len;
            while (f.pos < body.len) {
                const pc = f.pos;
                const op = try f.instruction();
                if (op == 0x51) m.eq += 1;
                if (op >= 0x20 and op <= 0x22) {
                    try t.expect(f.local < 4 + declared);
                    if (f.local >= 4) refs[f.local] = true;
                }
                if (pc != at) continue;
                try t.expect(op == 0x04 or op == 0x0d);
                try t.expectEqual(1, try annotations.uint());
                switch (try annotations.uint()) {
                    0 => m.unlikely += 1,
                    1 => m.likely += 1,
                    else => return error.BadHint,
                }
                count -= 1;
                at = if (count > 0) try annotations.uint() else body.len;
                try t.expect(at > pc);
                if (count == 0 and remaining > 0) {
                    index = try annotations.uint();
                    try t.expect(index > i);
                }
            }
            try t.expectEqual(0, count);
            m.locals += declared;
            m.used += std.mem.countScalar(bool, &refs, true);
            if (cg.dense) try t.expectEqual(m.used, m.locals);
        }
        try t.expectEqual(section.len, code.pos);
    }
    try t.expect(m.funcs > 0);
    try t.expectEqual(0, remaining);
    try t.expectEqual(annotations.bytes.len, annotations.pos);
    try t.expectEqual(cg.hints, m.custom != 0);
    if (cg.hints) try t.expect(m.unlikely >= m.funcs);
    return m;
}

extern "unkernel" fn kw_host_jit_compile(ptr: [*]const u8, len: usize, slot: u32, flags: u32) i32;
extern "unkernel" fn kw_host_jit_free(slot: u32) void;

pub fn Integration(comptime mach: type, comptime tier: type, comptime jc: type, comptime jit: type) type {
    return struct {
        const base = 0x10000;
        const add = 0x91000400; // ADD X0, X0, #1
        const ret = 0xd65f03c0;
        const br = 0xd61f0200; // BR X16
        const Machine = mach.Machine;

        fn make(m: *Machine, words: []const u32, n: usize) !jc.Region {
            var page: [128]u32 = undefined;
            for (0..n) |i| @memcpy(page[i * words.len ..][0..words.len], words);
            m.code(base, page[0 .. n * words.len]);
            var rg: jc.Region = .{ .cpu = m.cpu, .n = n };
            for (0..n) |i| {
                const b = try m.cpu.lookupIn(tier.Blocks, base + i * words.len * 4);
                rg.idx[i] = @intCast((@intFromPtr(b) - @intFromPtr(&m.cpu.priv.blocks)) / @sizeOf(@TypeOf(b.*)));
            }
            return rg;
        }

        fn emit(rg: *jc.Region) ![]u8 {
            const b = rg.block(0);
            var limit: usize = b.n;
            const size = try jit.C.emitModuleEx(rg.cpu, b, if (rg.n == 1) null else rg, &limit, true);
            return rg.cpu.priv.jit.buf[0..size];
        }

        test "a64 jit v27: count decoded locals, comparisons and bytes in large regions" {
            for ([_]usize{ 1, 8, 24, 32 }) |n| for ([_]u32{ ret, br }) |last| {
                var m = try Machine.init(t.allocator);
                defer m.deinit();
                const st = &m.cpu.priv.jit;
                st.caps = jc.cap_available | jc.cap_table | jc.cap_mem32 | jc.cap_simd | jc.cap_tail | jc.cap_chain;
                st.chain = true;
                var rg = try make(&m, &.{ add, last }, n);
                const bytes = try emit(&rg);
                const stats = try inspect(bytes);
                try t.expectEqual(1, stats.funcs);
                try t.expectEqual(if (cg.dense) @as(usize, 14) else if (last == ret) @as(usize, 82) else 68, stats.locals);
                const per: usize = if (last == ret) 1 else if (cg.precise) 2 else n;
                try t.expectEqual(10 + (if (n == 1) 0 else n * per), stats.eq);
                if (cg.hints) try t.expect(stats.likely >= 4 and stats.unlikely >= 4);
                if (n >= 24) {
                    if (cg.precise) try t.expect(bytes.len < 4000) else try t.expect(bytes.len > 6000);
                    std.debug.print("v27 n={d} reg={d} locals={d} used={d} eq={d} bytes={d} hints={d}\n", .{
                        n,         if (last == ret) @as(u8, 30) else 16, stats.locals, stats.used, stats.eq,
                        bytes.len, stats.likely + stats.unlikely,
                    });
                }
            };
        }

        test "a64 jit v27: SIMD and i32 scratch, two-byte local operands, FP and D-TLB" {
            for ([_]u32{ 0x4ea2843f, 0x5e024020, 0x1e622820, 0xf9400020 }) |op| {
                var m = try Machine.init(t.allocator);
                defer m.deinit();
                if (!jc.simd_ok) return error.SkipZigTest;
                m.cpu.priv.a64.isa = ~@as(u64, 0);
                m.cpu.priv.jit.chain = false;
                var rg = try make(&m, &.{ op, ret }, 1);
                const stats = try inspect(try emit(&rg));
                if (op == 0x5e024020) try t.expectEqual(13, stats.words);
                if (op != 0xf9400020) try t.expect(stats.vectors > 0);
                if (cg.hints and op == 0x1e622820) try t.expect(stats.likely > 0);
                if (cg.hints and op == 0xf9400020) try t.expect(stats.unlikely >= 2);
            }
        }

        test "a64 jit v27: return mask, PAC dispatch and forward-only plan" {
            if (!cg.precise) return error.SkipZigTest;
            var m = try Machine.init(t.allocator);
            defer m.deinit();
            m.cpu.priv.a64.isa = ~@as(u64, 0);
            m.cpu.priv.jit.caps &= ~jc.cap_v2;
            m.cpu.priv.jit.chain = false;
            const far = 0x14004000;
            const page = [_]u32{
                add, ret, add, far, add, far, add, far,
                add, far, add, far, add, far, add, far,
            };
            m.code(base, &page);
            var rg: jc.Region = .{ .cpu = m.cpu, .n = 8 };
            for (0..8) |i| {
                const b = try m.cpu.lookupIn(tier.Blocks, base + i * 8);
                rg.idx[i] = @intCast((@intFromPtr(b) - @intFromPtr(&m.cpu.priv.blocks)) / @sizeOf(@TypeOf(b.*)));
            }
            _ = try inspect(try emit(&rg));
            try t.expectEqual(1, rg.return_sites);
            if (jc.v26.flat) {
                try t.expect(!rg.flat_plan.backward);
                try t.expectEqual(0, rg.flat_plan.incoming);
                try t.expectEqual(1, rg.flat_plan.loops);
            }

            // BL and BLR link to end_pc. A followed BL records its link
            // inside the op. Authenticated calls also contribute a site.
            const arena = m.cpu.opArena(jit.Op);
            arena[m.cpu.opIndex(rg.block(1).op) + 1] = .{ .h = .bl, .imm = base + 4096 };
            arena[m.cpu.opIndex(rg.block(2).op) + 1] = .{ .h = .blr, .b = 16 };
            arena[m.cpu.opIndex(rg.block(3).op)] = .{ .h = .bl_f, .imm = base + 8, .d = 48 };
            arena[m.cpu.opIndex(rg.block(4).op) + 1] = .{ .h = .generic, .d = 0x01, .e = 0x08, .f = 0x3f, .g = 0xd7 };
            rg.return_sites = jit.branch.returnSites(&rg);
            try t.expectEqual(0b01101101, rg.return_sites);
            for ([_]u8{ 0x0b, 0x0f }) |key| {
                const pac = jit.Op{ .h = .generic, .d = 0xff, .e = key, .f = 0x5f, .g = 0xd6 };
                try t.expectEqual(rg.return_sites, jit.branch.indirectMask(&rg, pac));
            }
            for ([_]u8{ 0x1f, 0x3f }) |link| for ([_]u8{ 8, 12 }) |key| {
                const pac = jit.Op{ .h = .generic, .d = 1, .e = key, .f = link, .g = 0xd7 };
                try t.expectEqual(2, @popCount(jit.branch.indirectMask(&rg, pac)));
            };
        }

        test "a64 jit v27: checked miss goes through the normal exit with exact budget" {
            var m = try Machine.init(t.allocator);
            defer m.deinit();
            const st = &m.cpu.priv.jit;
            st.threshold = 262144;
            st.region_max = 8;
            var words = [_]u32{ add, br } ** 8;
            words[15] = mach.svc0;
            m.code(base, &words);
            for (0..8) |i| (try m.cpu.lookupIn(tier.Blocks, base + i * 8)).jx.st = 1;
            m.regs.x[16] = base + 56;
            m.regs.pc = base;
            try t.expectEqual(mach.EV_BUDGET, m.run(2));
            try t.expectEqual(base + 56, m.regs.pc);
            try t.expectEqual(1, m.regs.x[0]);
            try t.expectEqual(mach.EV_SYSCALL, m.run(2));
            try t.expectEqual(2, m.regs.x[0]);
            try t.expectEqual(4, m.cpu.icount);
            m.regs.pc = base;
            try t.expectEqual(mach.EV_SYSCALL, m.run(20));
            try t.expectEqual(4, m.regs.x[0]);
            try t.expectEqual(8, m.cpu.icount);
        }

        test "a64 jit v27: each v2 body has its own local map and hint offsets" {
            var m = try Machine.init(t.allocator);
            defer m.deinit();
            m.cpu.priv.jit.caps |= jc.cap_v2;
            var rg = try make(&m, &.{ add, mach.svc0 }, 16);
            const stats = try inspect(try emit(&rg));
            try t.expect(stats.funcs > 1);
        }

        test "a64 jit v27: V8 executes identical ADD and RET with the section removed" {
            var m = try Machine.init(t.allocator);
            defer m.deinit();
            const st = &m.cpu.priv.jit;
            st.chain = false;
            var rg = try make(&m, &.{ add, ret }, 1);
            const bytes = try emit(&rg);
            const stats = try inspect(bytes);
            const slot = st.slot_base + st.slot_off[0];
            const block = &m.cpu.priv.blocks[rg.idx[0]];
            const saved = block.jx.st;
            defer block.jx.st = saved;
            for (0..2) |pass| {
                var len = bytes.len;
                if (pass == 1 and cg.hints) {
                    len -= stats.code - stats.custom;
                    std.mem.copyForwards(u8, bytes[stats.custom..len], bytes[stats.code..]);
                }
                try t.expectEqual(0, kw_host_jit_compile(bytes.ptr, len, slot, 1));
                defer kw_host_jit_free(slot);
                m.regs.x[0] = 123;
                m.regs.x[30] = 0x44000;
                m.regs.pc = base;
                block.jx.st = jc.compiled;
                try t.expectEqual((77 << 8) | jc.code_done, jc.enter(m.cpu, block, &m.regs.x, 77));
                try t.expectEqual(124, m.regs.x[0]);
                try t.expectEqual(0x44000, m.regs.pc);
            }
        }
    };
}
