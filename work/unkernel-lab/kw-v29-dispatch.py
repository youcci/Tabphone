# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v29 dispatch. Apply after v27-codegen, before v26-emitter.

KW_V29_4WAY, KW_V29_SHARED_PROGRESS, KW_V29_XFER_CACHE and
KW_V29_PROLOGUE_PRUNE default to 1. Set all four to 0 for an exact no-op.
Based on pithings/unkernel f14432f (#323, #485), adapted for 32 members,
v27's sliding nursery, asynchronous installs and CPU-relative modules.
"""
import os
from pathlib import Path
import sys


def flag(name):
    key = 'KW_V29_' + name
    value = os.environ.get(key, '1')
    if value not in ('0', '1'):
        raise ValueError(f'{key} must be 0 or 1')
    return value == '1'


four, progress, xfer, prune = map(flag, (
    '4WAY', 'SHARED_PROGRESS', 'XFER_CACHE', 'PROLOGUE_PRUNE'))
tree = Path(sys.argv[1]).resolve()
if not any((four, progress, xfer, prune)):
    sys.exit(0)
if (tree / 'src/jit-emitter.zig').exists():
    raise ValueError('Apply kw-v26-emitter.py after kw-v29-dispatch.py')

emu = tree / 'src/emu'
jit = tree / 'src/a64/jit'
kw = emu / 'kwemu.zig'
jc = emu / 'jitcore.zig'
tier = jit.parent / 'tier.zig'
emit = jit / 'emit.zig'
tests = jit / 'tests.zig'
files = {}


def read(path):
    if path not in files:
        files[path] = path.read_text()
    return files[path]


def edit(path, old, new, count=1):
    s = read(path)
    if s.count(old) != count:
        raise ValueError(f'{path}: expected {count}, got {s.count(old)} for {old!r}')
    files[path] = s.replace(old, new)


def section(path, start, end, new):
    s = read(path)
    i = s.index(start)
    edit(path, s[i:s.index(end, i)], new)


# Pure helpers are shared by the engine and the standalone native tests.
helper = '''// SPDX-License-Identifier: GPL-2.0-only
const std = @import("std");

pub const ways = 4;
pub const sets = 65536 / ways;
pub fn blockSet(pc: u64) usize {
    return @intCast((((pc >> 2) ^ (pc >> 16)) & (sets - 1)) * ways);
}

pub fn wayIndex(set: usize, k: usize) usize {
    return (set ^ (k & ways)) + (k & (ways - 1));
}

/// Rotate equal scores. The caller has already checked for empty ways.
pub fn coldest(heat: []const u32, start: usize) usize {
    var w = start;
    for (1..heat.len) |k| {
        const i = (start + k) & (heat.len - 1);
        if (heat[i] < heat[w]) w = i;
    }
    return w;
}

pub fn spill(cpu: anytype, own: usize, comptime worth: anytype) usize {
    const mine = worth(cpu, own);
    if (mine == 0) return own;
    const next = (own ^ ways) & ~@as(usize, ways - 1);
    var best = own;
    var low = mine;
    for (next..next + ways) |i| {
        const value = worth(cpu, i);
        if (value < low) {
            low = value;
            best = i;
            if (low == 0) break;
        }
    }
    return best;
}
'''
edit(jc, 'pub const npool = 4096;', '''pub const npool = 4096;
const dispatch = @import("kwv29_dispatch.zig");''')

if four:
    section(kw, '/// Block table: 2-way', '/// Op arena (', '''const dispatch = @import("kwv29_dispatch.zig");
pub const block_ways = dispatch.ways;
const nsets = dispatch.sets;
const nblocks = block_ways * nsets;
''')
    section(kw, '/// Index of way 0 of pc', 'pub const Cpu =', '''/// Index of way zero. Fold at bit 16 so no PC bit is lost.
pub const blockSet = dispatch.blockSet;

''')
    section(kw, '        const b0 = &self.priv.blocks[set];', '        return self.lookupSlow', '''        inline for (0..block_ways) |k| {
            const b = &self.priv.blocks[set + k];
            if (b.pc == pc and (b.tgen == g0 or b.tgen == g1)) return b;
        }
''')
    slide = 'jc.spill(self,' in read(kw)
    if slide:
        edit(kw, '''        for (0..4) |k| {
            const b = &self.priv.blocks[(set ^ (k & 2)) + (k & 1)];''', '''        for (0..2 * block_ways) |k| {
            const b = &self.priv.blocks[dispatch.wayIndex(set, k)];''')
    else:
        edit(kw, 'for (self.priv.blocks[set..][0..2])', 'for (self.priv.blocks[set..][0..block_ways])')
    section(kw, '        const v = &self.priv.victim[set / 2];',
            '        const record = self.reserveDecode' if slide else '        if (self.priv.ops_used + D.max_slots',
            '''        const v = &self.priv.victim[set / block_ways];
        // Replace a stale copy in place, including a way in the spill set.
        const at: usize = for (0..if (jc.policy.slide) 2 * block_ways else block_ways) |k| {
            const i = dispatch.wayIndex(set, k);
            if (self.priv.blocks[i].pc == pc) break i;
        } else blk: {
            const w = if (jc.enabled) jc.victim(self, self.priv.blocks[set..][0..block_ways], v.*) else v.*;
            v.* = (v.* + 1) & (block_ways - 1);
            break :blk if (jc.enabled and jc.policy.slide) jc.spill(self, set + w) else set + w;
        };
        const b = &self.priv.blocks[at];
''')
    section(jc, '    const mine = worth(cpu, own);', '/// 0 if entry i', '''    return dispatch.spill(cpu, own, worth);
}

''')
    section(jc, '/// Block-table replacement (kwemu lookupSlow)', 'pub fn heatOf', '''/// Keep the v27 decay rate: age at most one surviving counter, on
/// its own scale (the eight passes of a potential leaf included).
pub fn victim(cpu: *Cpu, ways: []Block, alt: u8) usize {
    var heat: [kwemu.block_ways]u32 = undefined;
    var protected = false;
    for (0..ways.len) |k| {
        const i = (alt + k) & (ways.len - 1);
        if (ways[i].pc == std.math.maxInt(u64)) return i;
        heat[i] = heatOf(cpu, &ways[i]);
        protected = protected or heat[i] == std.math.maxInt(u32);
    }
    const w = dispatch.coldest(heat[0..ways.len], alt);
    if (heat[w] == std.math.maxInt(u32)) {
        kwemu.gx(cpu, kwemu.Gx.v_both_compiled, 1);
        return w;
    }
    if (protected and heat[w] != 0) {
        kwemu.gx(cpu, kwemu.Gx.v_by_compiled, 1);
        kwemu.gx(cpu, kwemu.Gx.v_by_compiled_lost, heat[w]);
    }
    for (1..ways.len) |k| {
        const i = (w + k) & (ways.len - 1);
        const keep = &ways[i];
        if (keep.jx.st == never or keep.jx.st >= compiled) continue;
        const loss = heat[i] >> 4;
        kwemu.gx(cpu, kwemu.Gx.v_halved, 1);
        kwemu.gx(cpu, kwemu.Gx.v_halved_lost, loss);
        keep.jx.st += loss;
        if (policy.visits) keep.jx.hits -= (keep.jx.hits >> 4) & ~@as(u32, 7);
        break;
    }
    return w;
}

''')
    edit(jc, 'blocks[set..][0..2]', 'blocks[set..][0..kwemu.block_ways]', 2)
    edit(jc, 'blocks[kwemu.blockSet(pc)..][0..2]', 'blocks[kwemu.blockSet(pc)..][0..kwemu.block_ways]')
    if not xfer:
        edit(jc, 'const nsets = @typeInfo(@FieldType(@FieldType(Cpu, "priv"), "blocks")).array.len / 2;',
             'const nsets = dispatch.sets;')
        edit(jc, 'e.k64(17);\n                e.op(W.i64_shr_u);\n                e.op(W.i64_xor);\n                e.k64(nsets - 1);',
             'e.k64(16);\n                e.op(W.i64_shr_u);\n                e.op(W.i64_xor);\n                e.k64(nsets - 1);')
        edit(jc, 'e.k64(2 * bs);', 'e.k64(kwemu.block_ways * bs);')
        edit(jc, 'for (0..2) |way| {\n                    if (way == 1)', 'for (0..kwemu.block_ways) |way| {\n                    if (way != 0)')
        section(jc, '            /// (`blocks`, 2 ways', '            /// the way if Block.pc',
                '''            /// (`blocks`, four ways). For each way, branch to the enclosing block at
''')
    # Preserve the last-index and collision tests with the new set geometry.
    section(tests, '    // 0x1fffc hashes to set', '    var words = [_]u32{0xd503201f}', '''    // 0xfffc hashes to set 16383; the last way still has member id 65536.
    const pc: u64 = 0xfffc;
    const set = kwemu.blockSet(pc);
    try t.expectEqual(@as(usize, 65532), set);
''')
    edit(tests, 'm.code(0x1f000, &words);\n    m.cpu.priv.victim[set / 2] = 1;',
         'm.code(0xf000, &words);\n    m.cpu.priv.victim[set / 4] = 3;')
    edit(tests, 'm.cpu.priv.blocks[set + 1]', 'm.cpu.priv.blocks[set + 3]', 2)
    edit(tests, '.blocks[set..][0..2]', '.blocks[set..][0..kwemu.block_ways]', 2)
    edit(tests, '.blocks[set_a..][0..2]', '.blocks[set_a..][0..kwemu.block_ways]')
    edit(jit / 'kw-v27-policy-test.zig', '(0x100000 ^ (k << 2)) + k * 0x20000',
         '(0x100000 ^ (k << 2)) + k * 0x10000')
    if (jit / 'kw-v27-leaf-test.zig').exists():
        edit(jit / 'kw-v27-leaf-test.zig', 'blocks[kwemu.blockSet(pc)..][0..2]',
             'blocks[kwemu.blockSet(pc)..][0..kwemu.block_ways]')

helper += '''
pub fn cluster(id: usize) usize {
    return switch (id) {
        2...4 => 0,
        5...7 => 1,
        8...11 => 2,
        else => 3,
    };
}

pub const burst = 4;
pub fn take(remaining: *u32) bool {
    if (remaining.* == 0) return false;
    remaining.* -= 1;
    return true;
}

// The low bits of the physical word address are implicit in the index
// (xor-folded with the tag). One atomic holds the rest, the decode's
// generation and the count. No separate key/value publication race.
pub const max_gen = (1 << 24) - 1;
pub fn Progress(comptime bits: u6) type {
    return extern struct {
        const Self = @This();
        const count_bits = bits + 8;
        const mask: u64 = (1 << count_bits) - 1;
        slots: [1 << bits]u64 = @splat(0),

        fn cell(q: *Self, host: u64) *u64 {
            const word = host >> 2;
            return &q.slots[@intCast((word ^ (word >> bits)) & (q.slots.len - 1))];
        }

        fn key(host: u64, gen: u32) u64 {
            return ((host >> (2 + bits)) << (24 + count_bits)) | (@as(u64, gen) << count_bits);
        }

        pub fn save(q: *Self, host: u64, gen: u32, th: u32, left: u32) void {
            if (host >= 1 << 34 or gen >= max_gen or left == 0 or left >= th or th <= 64) return;
            const done = @min(mask, th - @max(64, left));
            const tag = key(host, gen);
            const p = q.cell(host);
            var old = @atomicLoad(u64, p, .monotonic);
            while (true) {
                if (old & ~mask == tag and old & mask >= done) return;
                old = @cmpxchgWeak(u64, p, old, tag | done, .monotonic, .monotonic) orelse return;
            }
        }

        pub fn restore(q: *Self, host: u64, gen: u32, th: u32, ninsn: u16) u32 {
            if (host >= 1 << 34 or gen >= max_gen or th <= 64) return th;
            const entry = @atomicLoad(u64, q.cell(host), .monotonic);
            if (entry & ~mask != key(host, gen)) return th;
            // ready() compiles at <= ninsn. Even a full-length block must
            // interpret a real pass before it can request a compile.
            return @min(th, @max(64, @as(u32, ninsn) + 1, th -| @as(u32, @intCast(entry & mask))));
        }

        pub fn clear(q: *Self, host: u64, gen: u32) void {
            if (host >= 1 << 34 or gen >= max_gen) return;
            const p = q.cell(host);
            var old = @atomicLoad(u64, p, .monotonic);
            while (old & ~mask == key(host, gen) and old != 0)
                old = @cmpxchgWeak(u64, p, old, 0, .monotonic, .monotonic) orelse return;
        }
    };
}
'''

if progress:
    edit(kw, '    _pad_b: [3]u8 = @splat(0),', '''    // Saved at decode, never sampled afresh when evicting an old decode.
    heat_gen: [3]u8 = @splat(0),''')
    edit(jc, '    base_threshold: u32,', '''    base_threshold: u32,
    heat_cluster: u32,
    heat_tokens: u32,
    local_progress: dispatch.Progress(10),''')
    edit(jc, '    st.chain_epoch = 1;', '''    st.chain_epoch = 1;
    st.heat_cluster = progressCluster(cpu);
    st.heat_tokens = dispatch.burst;''')
    edit(jc, '/// Initial JIT state of a newly decoded block.', '''// Linux arch/wasm/mm/tlb.c defines kw_cpus[NR_CPUS]. Its first 12
// pointers are fixed before the respective CPU starts. A weak data
// relocation resolves to zero in the standalone harness and UP kernel.
// Read through a volatile pointer so LLVM cannot assume a non-null symbol.
var kernel_cpus: ?[*]const ?*Cpu = @extern(?[*]const ?*Cpu, .{ .name = "kw_cpus", .linkage = .weak });
fn progressCluster(cpu: *Cpu) u32 {
    const cpus = @as(*volatile ?[*]const ?*Cpu, &kernel_cpus).* orelse return 4;
    for (0..12) |id| if (cpus[id] == cpu) return @intCast(dispatch.cluster(id));
    return 3;
}

var shared_progress: [4]dispatch.Progress(15) align(128) = @splat(.{});
var generation: u32 align(128) = 1;
pub const restored: u8 = 1 << 5;

/// A block can depend on several physical pages (inlined leaves). Retire
/// the whole generation on code modification, including unknown aliases.
/// Saturation disables reuse rather than wrapping onto an old decode.
pub fn invalidateProgress() void {
    var old = @atomicLoad(u32, &generation, .seq_cst);
    while (old < dispatch.max_gen)
        old = @cmpxchgWeak(u32, &generation, old, old + 1, .seq_cst, .seq_cst) orelse return;
}

pub inline fn progressGeneration() u32 {
    return @atomicLoad(u32, &generation, .seq_cst);
}

pub fn decodeGeneration(b: *const Block) u32 {
    return std.mem.readInt(u24, &b.heat_gen, .little);
}

pub fn saveProgress(cpu: *Cpu, b: *const Block) void {
    const st = &cpu.priv.jit;
    const s = b.jx.st;
    if (b.pc == std.math.maxInt(u64) or s == never or s >= compiled or s >= st.threshold) return;
    const gen = decodeGeneration(b);
    if (gen != progressGeneration()) return;
    // A leaf probe's short countdown never represents a nearly-hot block.
    const left = st.threshold -| (countdown(cpu, b) -| s);
    if (st.heat_cluster < 4)
        shared_progress[st.heat_cluster].save(b.host, gen, st.threshold, left)
    else
        st.local_progress.save(b.host, gen, st.threshold, left);
}

/// b.host is the physical host page plus (pc & 4095), not the virtual PC.
pub fn restoreProgress(cpu: *Cpu, b: *Block, gen: u32) void {
    const st = &cpu.priv.jit;
    std.mem.writeInt(u24, &b.heat_gen, @intCast(gen), .little);
    if (b.flags & kwemu.block_again != 0 or gen != progressGeneration()) return;
    const th = st.threshold;
    const left = if (st.heat_cluster < 4)
        shared_progress[st.heat_cluster].restore(b.host, gen, th, b.ninsn)
    else
        st.local_progress.restore(b.host, gen, th, b.ninsn);
    if (left < b.jx.st and b.jx.st < compiled) {
        b.jx.st = left;
        b.flags |= restored;
    }
}

fn compiledProgress(cpu: *Cpu, b: *Block) void {
    const st = &cpu.priv.jit;
    b.flags &= ~restored;
    if (st.heat_cluster < 4)
        shared_progress[st.heat_cluster].clear(b.host, decodeGeneration(b))
    else
        st.local_progress.clear(b.host, decodeGeneration(b));
}

fn allowCompile(cpu: *Cpu, b: *Block) bool {
    if (b.flags & restored == 0) return true;
    if (dispatch.take(&cpu.priv.jit.heat_tokens)) return true;
    // Back off for this slice. Keep the restored marker through retries.
    b.jx.st = @min(cpu.priv.jit.threshold, @max(4096, b.jx.st));
    return false;
}

pub fn beginSlice(cpu: *Cpu) void {
    cpu.priv.jit.heat_tokens = dispatch.burst;
}

/// Initial JIT state of a newly decoded block.''')
    edit(tier, '    _ = epochCheck(cpu); // an exception return:', '''    if (jc.enabled) jc.beginSlice(cpu);
    _ = epochCheck(cpu); // an exception return:''')
    # Both the hot-block and page-batch paths can get here from ready().
    edit(jc, '            if (firstPasses(cpu, b)) return true;', '''            if (firstPasses(cpu, b)) return true;
            if (!allowCompile(cpu, b)) return false;''')
    edit(jc, '            if (firstPasses(cpu, b)) {', '''            if (!allowCompile(cpu, b)) return false;
            if (firstPasses(cpu, b)) {''')
    edit(jc, '            st.members_total += rg.n;', '''            // Also covers descriptor submission and asynchronous installs.
            for (rg.idx[0..rg.n]) |idx| compiledProgress(cpu, &cpu.priv.blocks[idx]);
            st.members_total += rg.n;''')
    edit(kw, 'pub fn bumpGlobalTlbEpoch() void {', '''pub fn bumpGlobalTlbEpoch() void {
    if (jc.enabled) jc.invalidateProgress();''')
    edit(kw, 'pub fn bumpGlobalTlbPage(page: u64) void {', '''pub fn bumpGlobalTlbPage(page: u64) void {
    if (jc.enabled) jc.invalidateProgress();''')
    edit(kw, '            m.mask &= ~bits;', '''            if (jc.enabled) jc.invalidateProgress();
            m.mask &= ~bits;''')
    edit(kw, '        const physical = self.hostPageOf(va);', '''        const physical = self.hostPageOf(va);
        if (jc.enabled and (physical == null or self.hasGlobalCodePage(physical.?))) jc.invalidateProgress();''')
    section(kw, '        // The same pc and host decoded again (after a reset discarded its',
            '        const heat: u32 =', '''        // Take the final victim, *after* spill. A stale decode cannot
        // republish its old counter under a new generation.
        const gen = if (jc.enabled) jc.progressGeneration() else 0;
        const same = jc.enabled and b.pc == pc and b.host == host and jc.decodeGeneration(b) == gen;
        if (jc.enabled and !same) jc.saveProgress(self, b);
        const was_restored = if (same) b.flags & jc.restored else 0;
''')
    edit(kw, 'if (jc.enabled and b.pc == pc and b.host == host and b.jx.st < jc.compiled)',
         'if (same and b.jx.st < jc.compiled)')
    edit(kw, '''                    b.host = host;
                    b.tgen = self.execGen(pc);''', '''                    if (jc.enabled and b.host != host and b.jx.st != jc.never and b.jx.st < jc.compiled) {
                        // v27 keeps a byte-verified local countdown across
                        // remaps. Never publish it for a different frame, or
                        // carry restored heat from the previous frame.
                        if (b.flags & jc.restored != 0) {
                            b.flags &= ~jc.restored;
                            b.jx = .{ .st = jc.countdown(self, b) };
                            b.host = host;
                            jc.restoreProgress(self, b, jc.progressGeneration());
                        } else b.heat_gen = @splat(0);
                    }
                    b.host = host;
                    b.tgen = self.execGen(pc);''')
    edit(kw, '''                    count(self, "revalidated", 1);
                    return b;
                }
''', '''                    count(self, "revalidated", 1);
                    return b;
                }
                // A failed raw-word check catches writes by the kernel that
                // were followed by a mapping flush instead of IC IVAU.
                if (jc.enabled and b.host == host and jc.decodeGeneration(b) == jc.progressGeneration())
                    jc.invalidateProgress();
''')
    edit(kw, '        // Without a JIT nothing counts passes:', '''        if (jc.enabled) {
            if (heat != jc.never and first == again) b.flags |= was_restored;
            jc.restoreProgress(self, b, gen);
        }
        // Without a JIT nothing counts passes:''')

helper += '''
pub const Xfer = extern struct {
    pc: u64,
    info: u64,
};

pub fn xferSet(pc: u64) usize {
    return @intCast(((pc >> 2) ^ (pc >> 13)) & 1023);
}

// A sentinel can never be a hit, even for an unaligned indirect target.
pub fn emptyPc(i: usize) u64 {
    return if (i == 0) 4 else 0;
}

pub fn pack(boff: u64, ninsn: u64, sm: u64, tidx: u64) u64 {
    // v27 has 32 members (17 bits with slot), and at most 64 insns.
    return boff | (ninsn << 24) | (sm << 31) | (tidx << 48);
}

pub const Transfers = extern struct {
    xfer: [1024][2]Xfer,
    xfer_pages: [16]u64,
    xfer_log: [256]u16,
    n: u32,

    pub fn init(q: *Transfers) void {
        q.n = q.xfer_log.len + 1;
        q.clear();
    }

    fn reset(q: *Transfers, i: usize) void {
        for (&q.xfer[i]) |*x| x.pc = emptyPc(i);
    }

    pub fn clear(q: *Transfers) void {
        if (q.n == 0) return;
        if (q.n > q.xfer_log.len) {
            for (0..q.xfer.len) |i| q.reset(i);
        } else {
            for (q.xfer_log[0..q.n]) |i| q.reset(i);
        }
        const pages: *volatile [16]u64 = &q.xfer_pages;
        for (0..16) |i| pages[i] = 0;
        q.n = 0;
    }

    pub fn hasPage(q: *const Transfers, vpn: u64) bool {
        return q.xfer_pages[(vpn >> 6) & 15] & (@as(u64, 1) << @intCast(vpn & 63)) != 0;
    }

    pub fn drop(q: *Transfers, pc: u64) void {
        const i = xferSet(pc);
        for (&q.xfer[i]) |*x| {
            if (x.pc == pc) x.pc = emptyPc(i);
        }
    }

    pub fn put(q: *Transfers, pc: u64, info: u64) void {
        const i = xferSet(pc);
        const set = &q.xfer[i];
        if (set[0].pc != pc) set[1] = set[0];
        set[0] = .{ .pc = pc, .info = info };
        const vpn = pc >> 12;
        q.xfer_pages[(vpn >> 6) & 15] |= @as(u64, 1) << @intCast(vpn & 63);
        if (q.n < q.xfer_log.len) q.xfer_log[q.n] = @intCast(i);
        if (q.n <= q.xfer_log.len) q.n += 1;
    }
};
'''

if xfer:
    # Preserve the larger v27 caches as a second chance for xfer conflicts.
    # All three now carry the same packed payload. A miss returns to run,
    # whose ordinary block lookup also handles spills, leaf probes and SMC.
    edit(jc, '    block_off: u32,\n    tbl_idx: u32,', '    info: u64,')
    edit(jc, '    // Packed 64-bit ChainEntry writes in chainOut require exact little-endian layout.',
         '    // Backing entries share the packed xfer payload.')
    edit(jc, 'std.debug.assert(@offsetOf(ChainEntry, "block_off") == 16 and @offsetOf(ChainEntry, "tbl_idx") == 20);',
         'std.debug.assert(@offsetOf(ChainEntry, "info") == 16 and @sizeOf(dispatch.Xfer) == 16);')
    edit(jc, '    cur_slot: u32,', '''    // 12-bit pool slot | (5-bit entry member << 12).
    cur_slot: u32,''')
    section(jc, '    /// 1024-bit guest VPN presence filter', '    /// Direct-mapped fast indirect-branch',
            '''    transfers: dispatch.Transfers,
''')
    section(jc, '/// Called by kw_cpu_init after the block has been zeroed.\npub inline fn markChainVpn',
            'pub inline fn invalidateChain', '''pub inline fn xferHasPage(cpu: *const Cpu, vpn: u64) bool {
    return cpu.priv.jit.transfers.hasPage(vpn);
}
pub const hasChainVpn = xferHasPage;

''')
    edit(jc, '''    const vpns: *volatile [16]u64 = &st.chain_vpns;
    for (0..16) |k| vpns[k] = 0;''', '    st.transfers.clear();')
    edit(jc, '    st.chain_epoch = 1;', '    st.chain_epoch = 1;\n    st.transfers.init();')
    # Cached PCs outlive an exec-TLB replacement. Losing a code mark must
    # retire them even if the TLB no longer has the corresponding page.
    edit(kw, '        var retired = false;\n        var it: ExecSets', '        var it: ExecSets')
    edit(kw, '                    retired = true;\n', '')
    edit(kw, '        if (retired and jc.enabled) jc.invalidateChain(self);',
         '        if (jc.enabled) jc.invalidateChain(self);')
    # Targeted removal, including when a safe-grow child inherits a home.
    for anchor in ('            b.jx.st = st.threshold; // recompiled when hot again',
                   '    b.jx.st = never;\n    bumpSlotGen(cpu, i);',
                   '        b.jx = .{ .st = memberSt(i, k) | ref_bit };'):
        indent = anchor[:len(anchor) - len(anchor.lstrip())]
        edit(jc, anchor, indent + 'cpu.priv.jit.transfers.drop(b.pc);\n' + anchor)
    edit(jc, '    const prev_slot = cpu.priv.jit.cur_slot;', '''    const prev_slot = lastSlot(cpu);
    const sm = slot | (@as(u32, @intCast(memberOf(b))) << 12);
    comptime std.debug.assert(npool <= 4096 and max_members <= 32);
    comptime std.debug.assert(blocks_off + 65536 * @sizeOf(Block) <= 1 << 24);''')
    section(jc, '    cpu.priv.jit.cur_slot = slot;', '    const irqp: u64 =', '''    const st = &cpu.priv.jit;
    st.cur_slot = sm;
    const tidx = st.slot_base + st.slot_off[slot];
    // Even if the v27 pending queue overflowed or the kernel did not
    // poll, do not publish an asynchronous stub as a transfer target.
    if (st.chain and tidx < 65536 and b.ninsn < 128 and (!policy.safe_grow or slotInstalled(slot))) {
        const info = dispatch.pack(@intFromPtr(b) - @intFromPtr(cpu), b.ninsn, sm, tidx);
        st.transfers.put(b.pc, info);
        const ce = &st.chain_cache[chainIndex(b.pc)];
        ce.* = .{ .pc = b.pc, .epoch = st.chain_epoch, .info = info, .slot = @intCast(slot),
            .ninsn = b.ninsn, .sgen = st.slot_gen[slot] };
        if (prev_slot != slot) st.slot_ic[prev_slot] = ce.*;
    }
''')
    edit(jc, '    return cpu.priv.jit.cur_slot;', '    return cpu.priv.jit.cur_slot & 0xfff;')
    edit(jc, 'members[cpu.priv.jit.cur_slot]', 'members[lastSlot(cpu)]')
    # All pool-row consumers, including branch.checkLeaves, issue this
    # particular CPU-relative load. Only the two dispatchers use i32.load.
    edit(jc, '''                e.uleb(alignment);
                e.uleb(off);
            }
            /// Push *irqp''', '''                e.uleb(alignment);
                e.uleb(off);
                if (opc == W.i64_load32_u and off == jit_off + @offsetOf(State, "cur_slot")) {
                    e.k64(0xfff);
                    e.op(W.i64_and);
                }
            }
            /// Push *irqp''')
    section(jc, '                // the entered member: (cur.st', '                e.op(W.br_table);',
            '                flatIndex(&e);\n')
    section(jc, '            e.mem(W.i64_load, 3, jit_off + @offsetOf(State, "cur"));\n            e.addr();\n            e.mem(W.i32_load, 2, jst_off);',
            '        }\n\n        fn emitMembers(', '''            e.mem(W.i32_load, 2, jit_off + @offsetOf(State, "cur_slot"));
            e.k32(12);
            e.op(W.i32_shr_u);
''')
    section(jc, '            /// At a function\'s single exit (registers stored', '            pub fn chainOut(', '''            /// A hit is an already validated transfer. A miss goes through
            /// run and enter, the only writer of new transfer records.
''')
    section(jc, '                const cc_off = jit_off + @offsetOf(State, "chain_cache");',
            '                // Load caller\'s pool slot once', '''                const cc_off = jit_off + @offsetOf(State, "chain_cache");
                const sic_off = jit_off + @offsetOf(State, "slot_ic");
                const ce_off = jit_off + @offsetOf(State, "chain_epoch");
                const own = l_next;
                const h = l_cur;
                const info = l_g;
                const off = jit_off + @offsetOf(State, "transfers") + @offsetOf(dispatch.Transfers, "xfer");
                e.open(W.block, W.void_t); // leave
                e.open(W.block, W.void_t); // found
                // xferSet(l_npc) * 32. Both ways fit one cache line.
                e.get(l_cpu);
                e.get(I.l_npc);
                e.k64(2);
                e.op(W.i64_shr_u);
                e.get(I.l_npc);
                e.k64(13);
                e.op(W.i64_shr_u);
                e.op(W.i64_xor);
                e.k64(1023);
                e.op(W.i64_and);
                e.k64(5);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.set(I.l_va);
                inline for (.{ 0, 16 }) |way| {
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load, 3, off + way);
                    e.get(I.l_npc);
                    e.op(W.i64_eq);
                    e.hintIf(W.void_t, way == 0);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load, 3, off + way + 8);
                    e.set(info);
                    if (way != 0) {
                        // Promote a way-one hit without changing the set log.
                        inline for (.{ 0, 8 }) |k| {
                            e.get(I.l_va);
                            e.addr();
                            e.get(I.l_va);
                            e.addr();
                            e.mem(W.i64_load, 3, off + k);
                            e.mem(W.i64_store, 3, off + 16 + k);
                        }
                        e.get(I.l_va);
                        e.addr();
                        e.get(I.l_npc);
                        e.mem(W.i64_store, 3, off);
                        e.get(I.l_va);
                        e.addr();
                        e.get(info);
                        e.mem(W.i64_store, 3, off + 8);
                    }
                    e.op(W.br);
                    e.uleb(1); // found
                    e.close();
                }
''')
    edit(jc, '                e.open(W.block, W.void_t); // ic_miss\n', '')
    edit(jc, '                e.uleb(1); // ic_miss', '                e.uleb(2); // leave')
    section(jc, '                e.uleb(0); // ic_miss', '                    // Compact open-module exit', '''                e.uleb(1); // leave
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "info"));
                e.set(info);
                e.close(); // found
                e.get(info);
                e.k64(31);
                e.op(W.i64_shr_u);
                e.k64(0x1ffff);
                e.op(W.i64_and);
                e.set(lt); // slot | member << 12
                e.get(l_cpu);
                e.get(info);
                e.k64(0xffffff);
                e.op(W.i64_and);
                e.op(W.i64_add);
                e.set(I.l_e); // Block pointer
                if (!e.closed) {
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "cur_slot"));
                    e.set(own);
''')
    edit(jc, '''                    e.get(lt);
                    e.get(own);
                    e.op(W.i64_ne);''', '''                    e.get(lt);
                    e.k64(0xfff);
                    e.op(W.i64_and);
                    e.get(own);
                    e.op(W.i64_ne);''')
    section(jc, '''                    e.get(l_cpu);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, @offsetOf(ChainEntry, "block_off"));''',
            '                    e.mem(W.i64_load32_u, 2, bhits_off);', '''                    e.get(I.l_e);
                    e.addr();
''')
    section(jc, '                // IC HIT: check budget', '            /// -Dkwemu-stats: count JitStats.hb', '''                e.get(l_jl);
                e.get(info);
                e.k64(24);
                e.op(W.i64_shr_u);
                e.k64(127);
                e.op(W.i64_and);
                e.tee(h);
                e.op(W.i64_lt_u);
                e.op(W.br_if);
                e.uleb(0);
                I.poll(e);
                e.hintBr(false);
                e.uleb(0);
                e.get(l_cpu);
                e.addr();
                e.get(I.l_e);
                e.mem(W.i64_store, 3, jit_off + @offsetOf(State, "cur"));
                e.get(l_cpu);
                e.addr();
                e.get(lt);
                e.mem(W.i64_store32, 2, jit_off + @offsetOf(State, "cur_slot"));
                e.statCx(Cx.chained);
                e.get(l_x);
                e.get(l_cpu);
                e.get(l_irq);
                e.get(l_jl);
                e.get(h);
                e.op(W.i64_sub);
                e.get(info);
                e.k64(48);
                e.op(W.i64_shr_u);
                if (e.mem32) e.op(W.i32_wrap);
                e.op(0x13); // return_call_indirect
                e.uleb(0);
                e.uleb(0);
                e.close(); // leave
                e.statCx(Cx.chain_left);
                e.close(); // if done
            }

''')

# v27 already intersects entryKilled across members. Restrict its v1
# proof to non-exiting instructions, extending it across followed branches
# as in #323. Keep v2's more restrictive checked-entry policy separate.
helper += '''
pub const Prefix = struct {
    read: u32 = 0,
    killed: u32 = 0,
    flags_read: bool = false,
    flags_killed: bool = false,

    pub fn op(p: *Prefix, u: anytype) void {
        p.read |= u.read;
        p.killed |= u.write & ~p.read;
        p.flags_read = p.flags_read or u.flags_read;
        p.flags_killed = p.flags_killed or (u.flags_write and !p.flags_read);
    }
};
'''
if prune:
    edit(emit, 'pub fn entryKilled(e: *Emit, entry_ops: []const Op) Use {', '''pub fn entryKilled(e: *Emit, entry_ops: []const Op) Use {
    if (!e.v2) {
        // preGuard returns at op 0 before the prologue. A later hand-back
        // stores every written register, so stop at the very first possible
        // exit, including b_far (which may need retrust), memory and FP.
        var prefix: @import("../../emu/kwv29_dispatch.zig").Prefix = .{};
        for (entry_ops) |o| {
            switch (family(o.h)) {
                .alu, .bits => prefix.op(usage(o)),
                .branch => switch (o.h) {
                    .b_f, .bl_f => prefix.op(usage(o)),
                    .bl => {
                        prefix.op(usage(o)); // unconditional write of X30
                        break;
                    },
                    else => break,
                },
                else => break,
            }
        }
        return .{ .write = prefix.killed, .flags_write = prefix.flags_killed };
    }''')

if four or xfer:
    # v27 counts i64.eq in a real closed module: four IC comparisons,
    # then two transfer tags or three comparisons per block-table way.
    edit(jit / 'kw-v27-codegen-test.zig', '10 + (if (n == 1) 0 else n * per)',
         f'{6 if xfer else 16} + (if (n == 1) 0 else n * per)')

name = 'kw-v29-dispatch-test.zig'
source = (Path(__file__).parent / name).read_text()
files[emu / 'kwv29_dispatch.zig'] = helper
files[tree / name] = source
files[jit / name] = source.replace('src/emu/kwv29_dispatch.zig', '../../emu/kwv29_dispatch.zig')
files[tests] = read(tests) + '''
comptime {
    if (jc.enabled) _ = @import("kw-v29-dispatch-test.zig").Integration(mach, tier, kwemu, jc, @import("emit.zig"));
}
'''
for path, s in files.items():
    path.write_text(s)
