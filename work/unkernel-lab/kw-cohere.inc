// SPDX-License-Identifier: GPL-2.0-or-later
// Exact cross-CPU instruction coherence with a 128 KiB global decoded-page
// filter and a 2048-entry lock-free page journal.
//
// - `code_epoch.v` remains on its own 128-byte cache line so compiled code
//   and block-boundary polls never share a line with writers (`issued`,
//   `journal`).
// - Before reading guest instruction bytes in `lookupSlow`, a CPU sets the
//   physical page's bit in `global_code_pages` (via a monotonic check and a
//   one-time seq_cst atomic OR).
// - On `IC IVAU`, the writer executes a local seq_cst barrier on its own
//   private padding word and checks `global_code_pages`. If no CPU has ever
//   decoded that physical page (e.g. freshly mapped MAP_PRIVATE binaries,
//   dyld/framework relocations, new JIT allocations), no remote CPU can hold
//   a translation of it and `code_epoch` is not bumped at all.
// - Otherwise, the physical page tag is recorded in a 2048-entry lock-free
//   ring journal (16 KiB) and `code_epoch.v` advances; remote CPUs retire
//   only matching pages in their local `marks` table (`retireTag`), falling
//   back to `retireAll` only on journal overflow, out-of-order missing stamp,
//   or unmapped/unknown physical page.
const max_stamp = std.math.maxInt(u64) >> 20;
const journal_size = 2048;
var code_epoch: extern struct {
    v: u64 align(128) = 0,
    pad0: [120]u8 = @splat(0),
    issued: u64 align(128) = 0,
    pad1: [120]u8 = @splat(0),
    journal: [journal_size]u64 align(128) = @splat(0),
} = .{};

inline fn entryFor(e: u64) *u64 {
    return &code_epoch.journal[@intCast(e & (journal_size - 1))];
}

fn recordPage(e: u64, page: ?u64) void {
    if (e == 0 or e > max_stamp) return;
    const word = if (page) |p| (e << 20) | ((p >> 12) & 0xfffff) else 0;
    @atomicStore(u64, entryFor(e), word, .seq_cst);
}

fn reserveChange() u64 {
    return @atomicRmw(u64, &code_epoch.issued, .Add, 1, .seq_cst) +% 1;
}

fn publishChange(e: u64, page: ?u64) void {
    recordPage(e, page);
    _ = @atomicRmw(u64, &code_epoch.v, .Max, e, .seq_cst);
}

fn retireChanges(cpu: *Cpu, seen: u64, e: u64) void {
    kwemu.gx(cpu, kwemu.Gx.remote_checks, 1);
    if (e <= seen or e > max_stamp or e - seen > journal_size) {
        kwemu.gx(cpu, kwemu.Gx.remote_overflow, 1);
        return cpu.retireAll();
    }
    var previous: u64 = std.math.maxInt(u64);
    var n = seen;
    while (n < e) {
        n += 1;
        const entry = @atomicLoad(u64, entryFor(n), .seq_cst);
        if ((entry >> 20) != n) {
            kwemu.gx(cpu, kwemu.Gx.remote_missing, 1);
            return cpu.retireAll();
        }
        const tag = (entry & 0xfffff) << 12;
        if (tag != previous) cpu.retireTag(tag);
        previous = tag;
    }
}

test "a64 tier: cohere journal rejects a raced stamp and an unrepresentable sequence" {
    const t = std.testing;
    const Machine = @import("machine.zig").Machine;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const pc = 0x18000;
    m.code(pc, &.{ 0xd2800020, 0xd4000001 });
    _ = try m.cpu.lookupIn(Blocks, pc);
    const before = m.cpu.execGenOf(pc);
    const future = epochNow() + journal_size + 1;
    retireChanges(m.cpu, future - 1, future);
    const after = m.cpu.execGenOf(pc);
    try t.expect(before != after);
    retireChanges(m.cpu, max_stamp, max_stamp + 1);
    try t.expect(m.cpu.execGenOf(pc) != after);
}

test "a64 tier: cohere journal handles publishers finishing out of order" {
    const t = std.testing;
    const Machine = @import("machine.zig").Machine;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const pc = 0x10000;
    m.code(pc, &.{ 0xd2800020, 0xd4000001 });
    _ = try m.cpu.lookupIn(Blocks, pc);
    const before = m.cpu.execGenOf(pc);
    const first = reserveChange();
    const later = reserveChange();
    publishChange(later, 0x50000);
    try t.expect(epochCheck(m.cpu));
    try t.expect(m.cpu.execGenOf(pc) != before);
    publishChange(first, 0x80000);
    try t.expectEqual(later, epochNow());
    try t.expect(!epochCheck(m.cpu));
}
