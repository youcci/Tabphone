// One table per VM. A collision, a remap or a delayed writer can only
// affect when the current instructions are compiled. No entry supplies
// ops, executable code, a host pointer, a generation or a table slot.
const hints_n = 32768;
var compile_hints: [hints_n]u64 align(128) = @splat(0);

inline fn hintTag(pc: u64, host: u64) u64 {
    // Include both the virtual address and the translated page. The
    // shared library can be mapped at the same address by many services.
    const key = (pc >> 2) ^ ((host >> 12) *% 0xd6e8feb86659fd93);
    return (key *% 0x9e3779b97f4a7c15) | 1;
}

inline fn hintEntry(tag: u64) *u64 {
    return &compile_hints[@intCast(tag >> 49)];
}

pub fn noteCompiled(pc: u64, host: u64) void {
    const tag = hintTag(pc, host);
    @atomicStore(u64, hintEntry(tag), tag, .monotonic);
}

pub inline fn priorBudget(pc: u64, host: u64, threshold: u32, left: u32) u32 {
    const early = threshold >> 2;
    if (threshold < 65536 or left <= early) return left;
    const tag = hintTag(pc, host);
    return if (@atomicLoad(u64, hintEntry(tag), .monotonic) == tag) early else left;
}
