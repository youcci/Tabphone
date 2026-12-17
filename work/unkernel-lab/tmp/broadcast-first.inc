// The epoch itself remains a full 64-bit sequence number. Generated code
// continues to poll just that word. Use part of its existing padding as
// an eight-entry journal. One atomic word contains a complete stamp and
// the low 20 bits of the linear-memory page number. Page collisions can
// invalidate additional code, never hide an invalidation.
const max_stamp = std.math.maxInt(u64) >> 20;
const journal_size = 8;
var code_epoch: extern struct {
    v: u64 align(128) = 0,
    pad: [56]u8 = @splat(0),
    journal: [journal_size]u64 = @splat(0),
} = .{};

inline fn entryFor(e: u64) *u64 {
    return &code_epoch.journal[@intCast(e & (journal_size - 1))];
}

// Writers reserve the sequence before recording the page. A reader can
// race that store, or a later overwrite. Any missing, stale or unknown
// entry means a full invalidation. Do not truncate a sequence to fit it.
fn recordPage(e: u64, page: ?u64) void {
    if (e == 0 or e > max_stamp) return;
    const word = if (page) |p| (e << 20) | ((p >> 12) & 0xfffff) else 0;
    @atomicStore(u64, entryFor(e), word, .seq_cst);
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
        // No instructions run during this loop. Adjacent invalidations of
        // different lines of one page need only one local generation change.
        if (tag != previous) cpu.retireTag(tag);
        previous = tag;
    }
}

test "a64 tier: broadcast journal rejects a raced stamp and an unrepresentable sequence" {
    const t = std.testing;
    const Machine = @import("machine.zig").Machine;
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    const pc = 0x18000;
    m.code(pc, &.{ 0xd2800020, 0xd4000001 });
    _ = try m.cpu.lookupIn(Blocks, pc);
    const before = m.cpu.execGenOf(pc);
    // A concurrent writer may already have reused the same ring slot.
    // Use a future sequence definitely absent from the eight records.
    const future = epochNow() + journal_size + 1;
    retireChanges(m.cpu, future - 1, future);
    const after = m.cpu.execGenOf(pc);
    try t.expect(before != after);
    retireChanges(m.cpu, max_stamp, max_stamp + 1);
    try t.expect(m.cpu.execGenOf(pc) != after);
}
