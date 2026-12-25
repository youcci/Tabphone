# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v26. Run from a clean, pinned vendor archive with the kw-* patches.

The compile import can return success before table.set. Probe the slot using
the existing cpu=0 warm call, both at submission and between guest runs.
Only installed modules can retire a parent or advertise a recipe. No host
changes, guest memory reads inside jit_busy, or CPU pointers in shared data.
"""
import os
from pathlib import Path
import subprocess
import sys


def flag(name, default='1'):
    value = os.environ.get('KW_V26_' + name, default)
    if value not in ('0', '1'):
        raise ValueError(f'KW_V26_{name} must be 0 or 1')
    return value == '1'


shadow = flag('SHADOW_GROW', '0')
recipes = flag('SHARED_RECIPES', '0')
flat = flag('FLAT_OPT', '1')
target = Path(sys.argv[1]).resolve()
# Always start with shipped v25 growth. Its experimental no-free variant
# omits the very members which a shadow must retain.
subprocess.run([sys.executable, 'kw-v25-opt.py', str(target)], check=True,
               env={**os.environ, 'KW_V25_NO_FREE_GROW': '0'})
core = target / 'src/emu/jitcore.zig'
source = core.read_text()


def replace(before, after):
    global source
    if source.count(before) != 1:
        raise ValueError(f'Expected one jitcore anchor, got {source.count(before)}: {before!r}')
    source = source.replace(before, after)


def before(anchor, code):
    replace(anchor, code + anchor)


def after(anchor, code):
    replace(anchor, anchor + code)


# Pure data structures are also exercised by zig test in the patched tree.
helpers = """// SPDX-License-Identifier: GPL-2.0-only
const std = @import("std");
pub const shadow = %s;
pub const recipes = %s;
pub const flat = %s;
""" % tuple(str(v).lower() for v in (shadow, recipes, flat))
helpers += """
pub const slots = 4096;
pub const members = 32;

// CPU-private, zero-initialized. All links are slot+1. A slot can only be
// in one pair. Free, drop and reset detach links before a slot is reused.
pub const Book = extern struct {
    shadow_parent: [slots]u16 = @splat(0),
    shadow_parent_gen: [slots]u32 = @splat(0),
    shadow_child: [slots]u16 = @splat(0),
    prev: [slots]u16 = @splat(0),
    next: [slots]u16 = @splat(0),
    first: u16 = 0,
    last: u16 = 0,
    count: u16 = 0,

    pub fn paired(q: *const Book, i: usize) bool {
        return q.shadow_child[i] != 0 or q.shadow_parent[i] != 0;
    }

    pub fn pair(q: *Book, i: usize, j: usize, gen: u32) void {
        std.debug.assert(i != j and !q.paired(i) and !q.paired(j));
        q.shadow_parent[j] = @intCast(i + 1);
        q.shadow_parent_gen[j] = gen;
        q.shadow_child[i] = @intCast(j + 1);
    }

    pub fn detach(q: *Book, i: usize) void {
        const parent = q.shadow_parent[i];
        const child = q.shadow_child[i];
        if (parent != 0) q.shadow_child[parent - 1] = 0;
        if (child != 0) q.shadow_parent[child - 1] = 0;
        q.shadow_child[i] = 0;
        q.shadow_parent[i] = 0;
    }

    pub fn waiting(q: *const Book, i: usize) bool {
        return q.first == i + 1 or q.prev[i] != 0;
    }

    pub fn push(q: *Book, i: usize) void {
        std.debug.assert(!q.waiting(i));
        const link: u16 = @intCast(i + 1);
        if (q.last == 0) q.first = link else q.next[q.last - 1] = link;
        q.prev[i] = q.last;
        q.last = link;
        q.count += 1;
    }

    pub fn remove(q: *Book, i: usize) void {
        if (!q.waiting(i)) return;
        const p = q.prev[i];
        const n = q.next[i];
        if (p == 0) q.first = n else q.next[p - 1] = n;
        if (n == 0) q.last = p else q.prev[n - 1] = p;
        q.next[i] = 0;
        q.prev[i] = 0;
        q.count -= 1;
    }
};

pub const Recipe = extern struct {
    entry_pc: u64,
    member_pcs: [members]u64,
    code_hash64: u64,
    isa: u64,
    feat_flags: u32,
    count: u32,
};

pub const Directory = struct {
    const Bucket = extern struct {
        seq: u32 = 0,
        data: Recipe = std.mem.zeroes(Recipe),
    };
    // Keep the whole directory within the slack in v25's last imported
    // memory page. A peer can get hot at any member. The 2048 PC buckets
    // reference 128 full-width recipes, with no truncation for 32 members.
    // Each link packs a 25-bit generation and a 7-bit record index.
    buckets: [128]Bucket = @splat(.{}),
    aliases: [2048]u32 = @splat(0),

    pub fn index(pc: u64) usize {
        return @intCast(((pc >> 2) *% 0x9e3779b97f4a7c15) >> 53);
    }

    pub fn publish(dir: *Directory, r: *const Recipe) bool {
        const id = index(r.entry_pc) & (dir.buckets.len - 1);
        const b = &dir.buckets[id];
        const seq = @atomicLoad(u32, &b.seq, .acquire);
        if (seq & 1 != 0 or @cmpxchgStrong(u32, &b.seq, seq, seq + 1, .acq_rel, .monotonic) != null)
            return false; // hot collision: drop the hint, never spin
        const d = &b.data;
        // Atomic payload too: the reader may overlap the next writer.
        @atomicStore(u64, &d.entry_pc, r.entry_pc, .release);
        @atomicStore(u64, &d.code_hash64, r.code_hash64, .release);
        @atomicStore(u64, &d.isa, r.isa, .release);
        @atomicStore(u32, &d.feat_flags, r.feat_flags, .release);
        @atomicStore(u32, &d.count, r.count, .release);
        for (0..r.count) |m| @atomicStore(u64, &d.member_pcs[m], r.member_pcs[m], .release);
        const next = (seq +% 2) & 0x03ff_fffe;
        const even = if (next == 0) 2 else next;
        @atomicStore(u32, &b.seq, even, .release);
        const link = (even << 6) | @as(u32, @intCast(id));
        for (r.member_pcs[0..r.count]) |pc| @atomicStore(u32, &dir.aliases[index(pc)], link, .release);
        return true;
    }

    pub fn read(dir: *const Directory, pc: u64, out: *Recipe) bool {
        const link = @atomicLoad(u32, &dir.aliases[index(pc)], .acquire);
        const seq = (link >> 7) << 1;
        if (seq == 0) return false;
        const b = &dir.buckets[link & (dir.buckets.len - 1)];
        if (@atomicLoad(u32, &b.seq, .acquire) != seq) return false;
        const d = &b.data;
        out.count = @atomicLoad(u32, &d.count, .acquire);
        if (out.count == 0 or out.count > members) return false;
        out.entry_pc = @atomicLoad(u64, &d.entry_pc, .acquire);
        out.code_hash64 = @atomicLoad(u64, &d.code_hash64, .acquire);
        out.isa = @atomicLoad(u64, &d.isa, .acquire);
        out.feat_flags = @atomicLoad(u32, &d.feat_flags, .acquire);
        var found = false;
        for (0..out.count) |m| {
            const member = @atomicLoad(u64, &d.member_pcs[m], .acquire);
            if (m != 0 and member <= out.member_pcs[m - 1]) return false;
            out.member_pcs[m] = member;
            found = found or member == pc;
        }
        return found and out.entry_pc == out.member_pcs[0] and @atomicLoad(u32, &b.seq, .acquire) == seq;
    }
};

// The ordinary flat dispatch remains the fallback for a back edge.
// A forward branch still goes through its target's checked entry.
pub const FlatPlan = struct {
    incoming: u32 = 0,
    loops: u32 = 0,
    backward: bool = false,

    pub fn bit(i: usize) u32 {
        return @as(u32, 1) << @intCast(i);
    }

    pub fn edge(plan: *FlatPlan, from: usize, to: usize) void {
        if (from == to) {
            plan.loops |= bit(from);
        } else {
            plan.incoming |= bit(to);
            plan.backward = plan.backward or to < from;
        }
    }

    pub fn indirect(plan: *FlatPlan, from: usize) void {
        plan.loops |= bit(from);
        plan.backward = true;
        plan.incoming = ~@as(u32, 0);
    }
};
"""
(target / 'src/emu/kwv26.zig').write_text(helpers)

after('pub const npool = 4096;', '''
pub const v26 = @import("kwv26.zig");
comptime {
    std.debug.assert(npool == v26.slots and max_members == v26.members);
}
''')

if shadow or recipes:
    after('    buf: [buf_size]u8,', '''
    installs: v26.Book,''')
    before('    st.live_slots = 0;', '''    // A host reset drops the old table, including outstanding async work.
    const book: [*]volatile u8 = @ptrCast(&st.installs);
    for (0..@sizeOf(v26.Book)) |k| book[k] = 0;
''')
    before('    jx(cpu, Jx.free_why + @intFromEnum(why), 1);', '''    st.installs.remove(i);
    st.installs.detach(i);
''')
    before('    b.jx.st = never;\n    bumpSlotGen(cpu, i);', '''    cpu.priv.jit.installs.detach(i);
''')
    after('        if (st.owner[i] == 0 or st.page[i] != b.pc >> 12) continue;', '''
        if (st.installs.paired(i)) continue;''')
    before('            b.jx.hits += 1;', '''            // A keep-live upgrade has no stub transition to probe. Never
            // replace the metadata of an outstanding submission.
            if (st.installs.waiting(s) or st.installs.paired(s)) return false;
''')
    # One shared non-inlined body keeps 4096 stubs small and distinct.
    replace('''            const off = @offsetOf(Cpu, "priv") + @offsetOf(@FieldType(Cpu, "priv"), "jit") + @offsetOf(State, "last_stub");
            const p: *volatile u32 = @ptrFromInt(cpu + off);
            p.* = id;
            return jl << 8; // handed back at op 0, nothing retired''',
            '''            return stubResult(cpu, jl, id);''')
    before('fn Stub(comptime id: u32) type {', '''noinline fn stubResult(cpu: u64, jl: u64, id: u32) u64 {
    if (cpu != 0) {
        const p: *volatile u32 = @ptrFromInt(cpu + jit_off + @offsetOf(State, "last_stub"));
        p.* = id;
    }
    return jl << 8;
}

// Both flat and v2 exports return 0 for the cpu=0 warm call. A stub
// returns the untouched budget instead. No guest code or memory access.
pub noinline fn slotInstalled(i: usize) bool {
    return pool[i](0, 0, 0, 1) == 0;
}

''')
    before('    /// Member being emitted.\n    cur: usize = 0,', '''    shadow_of: ?usize = null,
    parent_gen: u32 = 0,
''')
    before('        /// Compile b (it got hot);', '''        fn finishInstall(cpu: *Cpu, j: usize) void {
            // Probe fresh slots only. A keep-live upgrade can still point
            // at an earlier, unsorted version.
            const st = &cpu.priv.jit;
            if (!slotInstalled(j)) {
                st.installs.push(j);
                return;
            }
            if (v26.shadow and st.installs.shadow_parent[j] != 0) promote(cpu, j);
            if (v26.recipes) publishRecipe(cpu, j);
        }

        // JS installs only between calls into this CPU. Poll the outstanding
        // FIFO at kw_run entry, outside the per-block and chain hot paths.
        pub noinline fn pollInstalls(cpu: *Cpu) void {
            const q = &cpu.priv.jit.installs;
            windowOpen(cpu);
            const count = @min(q.count, 32);
            for (0..count) |_| {
                if (q.first == 0) break;
                const j = q.first - 1;
                q.remove(j);
                finishInstall(cpu, j);
            }
            _ = windowClose(cpu); // no lookup has happened yet
        }

''')
    tier = target / 'src/a64/tier.zig'
    text = tier.read_text()
    anchor = '    _ = epochCheck(cpu); // an exception return: a context synchronisation'
    assert text.count(anchor) == 1
    tier.write_text(text.replace(anchor, anchor + '''
    if (jc.enabled and cpu.priv.jit.installs.first != 0) jit.C.pollInstalls(cpu);'''))
    after('            var closed = false;\n            var limit: usize = b.n;', '''
            var shortened = false;''')
    after('                    error.Overflow => {\n                        closed = true;', '''
                        shortened = true;''')
    after('            st.members_total += rg.n;\n            st.compiles += 1;', '''
            if (!keep_live) {
                if (v26.shadow and !shortened) linkShadow(cpu, rg, i);
                // Closed-by-overflow prefixes cannot be reproduced from PCs.
                if (st.installs.shadow_parent[i] != 0 or (v26.recipes and
                    (rg.n > 1 or I.isLeafOps(I.ops(cpu, b))) and
                    !shortened))
                    finishInstall(cpu, i);
            }''')

    before('        /// Compile b (it got hot);', '''        fn linkShadow(cpu: *Cpu, rg: *const Region, j: usize) void {
            const i = rg.shadow_of orelse return;
            const st = &cpu.priv.jit;
            // Tenuring the new members could have evicted i in the meantime.
            if (i != j and st.owner[i] != 0 and st.slot_gen[i] == rg.parent_gen)
                st.installs.pair(i, j, rg.parent_gen);
        }

        fn promote(cpu: *Cpu, j: usize) void {
            const st = &cpu.priv.jit;
            const q = &st.installs;
            const i = q.shadow_parent[j] - 1;
            const valid = q.shadow_child[i] == j + 1 and st.owner[i] != 0 and
                st.slot_gen[i] == q.shadow_parent_gen[j];
            q.detach(j);
            if (!valid) return;
            // Verify every live home before changing any mapping.
            // Tenured op numbers do not survive re-decode.
            for (st.members[i], st.member_op[i]) |id, op| {
                if (id == 0) break;
                const b = &cpu.priv.blocks[id - 1];
                if (slotOf(b) != i + 1) continue;
                if (b.op != op) return;
                for (st.members[j], st.member_op[j]) |child, child_op| {
                    if (child == id and child_op == op) break;
                } else return;
            }
            // Only this CPU touches its mappings. There is no guest, host
            // callback or other observer between these stores and freeSlot.
            for (st.members[j], 0..) |id, m| {
                if (id == 0) break;
                const b = &cpu.priv.blocks[id - 1];
                if (slotOf(b) == i + 1) b.jx.st = memberSt(j, m) | ref_bit;
            }
            freeSlot(cpu, i, .grow);
            st.grows += 1;
        }

''')
    before('        /// Compile b (it got hot);', '''        // Hash the saved decode, never a guest page inside the compile
        // window. PC, length and raw words uniquely define the decoder input.
        fn hashBlock(cpu: *Cpu, b: *const Block, seed: u64) u64 {
            const raw: [*]const u32 = @ptrCast(cpu.opArena(Op) + cpu.opIndex(b.op) + b.n);
            var h = (seed ^ b.pc) *% 0x100000001b3;
            h = (h ^ b.ninsn) *% 0x100000001b3;
            for (raw[0..b.ninsn]) |word| h = (h ^ word) *% 0x100000001b3;
            return h;
        }

        fn features(st: *const State) u32 {
            return st.caps | (@as(u32, @min(st.region_max, max_members)) << 16) | (@as(u32, @intFromBool(st.chain)) << 31);
        }

        fn publishRecipe(cpu: *Cpu, i: usize) void {
            const st = &cpu.priv.jit;
            var r: v26.Recipe = undefined;
            r.count = 0;
            r.isa = cpu.priv.a64.isa;
            r.feat_flags = features(st);
            r.code_hash64 = 0xcbf29ce484222325;
            for (st.members[i], st.member_op[i]) |id, op| {
                if (id == 0) break;
                const b = &cpu.priv.blocks[id - 1];
                if (b.op != op or b.op == kwemu.op_gone) return;
                if (r.count != 0 and b.pc <= r.member_pcs[r.count - 1]) return;
                r.member_pcs[r.count] = b.pc;
                r.count += 1;
                r.code_hash64 = hashBlock(cpu, b, r.code_hash64);
            }
            if (r.count == 0) return;
            r.entry_pc = r.member_pcs[0];
            _ = directory.publish(&r);
        }

''')
    after('pub const v26 = @import("kwv26.zig");', '''
pub var directory: v26.Directory align(128) = .{};''')

if shadow:
    # v25's clock can evict a live entry despite unused slots further on.
    before('/// A free pool entry, evicting one (clock, second chance) if none is free.', '''fn allocShadow(st: *State) usize {
    // The headroom test guarantees a free slot, even after tenuring.
    std.debug.assert(st.live_slots < npool);
    while (st.owner[st.hand] != 0) st.hand = (st.hand + 1) % npool;
    const i = st.hand;
    st.hand = (i + 1) % npool;
    return i;
}

''')
    replace('                const slot_i = allocSlot(cpu);',
            '                const slot_i = if (rg.shadow_of != null) allocShadow(st) else allocSlot(cpu);')
    replace('''                freeSlot(cpu, i, .grow);
                st.grows += 1;''', '''                // findRegion already established at least one live home.
                // Keep precisely v25's gather (including all usable guests).
                if (st.live_slots < npool - 256) {
                    rg.shadow_of = i;
                    rg.parent_gen = st.slot_gen[i];
                } else {
                    freeSlot(cpu, i, .grow);
                    st.grows += 1;
                }''')

if recipes:
    # Validate outside jit_busy. A current tag/generation pins the executable
    # mapping until the next flush. Do not fetch through an old b.host, walk
    # page tables, decode a missing block or disturb the local replacement state.
    before('        /// Compile b (it got hot);', '''        const Replay = struct {
            idx: [max_members]u32 = undefined,
            n: usize = 0,

            fn covers(p: *const Replay, rg: *const Region) bool {
                for (rg.idx[0..rg.n]) |idx| {
                    for (p.idx[0..p.n]) |id| {
                        if (idx == id) break;
                    } else return false;
                }
                return true;
            }
        };

        fn validDecode(cpu: *Cpu, b: *const Block) bool {
            if (b.tgen == 0 or b.op == kwemu.op_gone) return false;
            const vpn = b.pc >> 12;
            const set = 2 * (vpn % xtlb_sets);
            for (cpu.priv.tlb_x[set..][0..2]) |way| {
                if (way.tag != vpn or way.gen != b.tgen) continue;
                const host = b.pc +% way.add;
                return b.host == host and @import("../a64/tier.zig").Blocks.validate(cpu, b, host);
            }
            return false;
        }

        // A hint cannot trigger a compile. Only the normal hot path gets
        // here. Verify every local translation, instruction and feature.
        fn planReplay(cpu: *Cpu, b: *const Block, p: *Replay) bool {
            const st = &cpu.priv.jit;
            var r: v26.Recipe = undefined;
            if (!directory.read(b.pc, &r) or r.count > st.region_max or
                r.feat_flags != features(st) or r.isa != cpu.priv.a64.isa) return false;
            var h: u64 = 0xcbf29ce484222325;
            for (r.member_pcs[0..r.count], 0..) |pc, m| {
                const set = kwemu.blockSet(pc);
                for (cpu.priv.blocks[set..][0..2], set..) |*x, idx| {
                    if (x.pc != pc) continue;
                    if ((pc == b.pc and x != b) or x.jx.st == never or
                        !validDecode(cpu, x) or !usable(cpu, x)) return false;
                    h = hashBlock(cpu, x, h);
                    p.idx[m] = @intCast(idx);
                    break;
                } else return false;
            }
            if (h != r.code_hash64) return false;
            p.n = r.count;
            return true;
        }

''')
    before('            windowOpen(cpu);\n            // An interrupt that is already pending', '''            var replay: Replay = .{};
            const hit = planReplay(cpu, b, &replay);
''')
    replace('            gatherRegion(cpu, b, &rg);',
            '            gatherRegion(cpu, b, &rg, if (hit) &replay else null);')
    replace('        fn gatherRegion(cpu: *Cpu, b: *Block, rg: *Region) void {',
            '        fn gatherRegion(cpu: *Cpu, b: *Block, rg: *Region, replay: ?*const Replay) void {')
    before('            var extra: Neighbors = .{};', '''            // A recipe must be a superset of every retained parent member.
            // Keep b first until install's canonical sort (overflow handling).
            if (replay) |p| {
                if (p.n <= max_limit and p.covers(rg)) {
                    for (p.idx[0..p.n]) |idx| addMember(rg, idx);
                    return;
                }
            }
''')

if flat:
    # v25 calls this path emitModuleEx -> emitMembers -> emitMembersOf.
    # Single blocks already bypass emitMembers. Optimize those exits too.
    after('    cur_pos: u32 = 0,', '''
    flat_plan: v26.FlatPlan = .{},
    checked_depth: [max_members]u32 = undefined,''')
    after('            closed: bool = false,', '''
            has_side: bool = false,
            has_syscall: bool = false,''')
    after('            pub fn exit(e: *Emit, npc: u64, code: u64) void {', '''
                if (code >= code_side) e.has_side = true;
                if (code == code_syscall) e.has_syscall = true;''')
    replace('''            if (rg != null) regionExit(&e);
            e.chainOut(if (rg == null) b.ninsn else null);''',
            '''            // No member transfers: enter/chainOut already stored the
            // correct Block pointer. Only actual code_side exits need a refund.
            if (rg) |r| if (r.flat_plan.incoming != 0) regionExit(&e);
            // SVC terminates a single block. Without a side exit the
            // only other outcomes are handbacks, which never chain.
            if (rg != null or !e.has_syscall or e.has_side)
                e.chainOut(if (rg == null and e.has_side) b.ninsn else null);''')
    replace('''                    e.uleb(e.nest - (rg.top + 2 * (rg.list_len - t_pos)));''',
            '''                    const label = if (!e.v2 and !rg.flat_plan.backward)
                        rg.checked_depth[t_pos]
                    else
                        rg.top + 2 * (rg.list_len - t_pos);
                    e.uleb(e.nest - label);''')
    after('                if (t == rg.cur) {', '''
                    std.debug.assert(e.v2 or rg.flat_plan.loops & v26.FlatPlan.bit(t) != 0);''')
    before('                e.k64(2 * @as(u64, t_pos));', '''                std.debug.assert(e.v2 or rg.flat_plan.backward);
''')
    # Reuse the emitter's edge scan. Atomic and generic fallback exits
    # (PC+4) are absent from I.targets. A BL inlining a return continuation
    # may also branch back to the caller.
    flat_start = source.index('        fn emitMembers(e: *Emit, cpu: *Cpu, rg: *Region) void {')
    flat_end = source.index('            var all: [max_members]u8 = undefined;', flat_start)
    replace(source[flat_start:flat_end], '''        fn flatIndex(e: *Emit) void {
            e.get(l_cpu);
            e.addr();
            e.mem(W.i64_load, 3, jit_off + @offsetOf(State, "cur"));
            e.addr();
            e.mem(W.i32_load, 2, jst_off);
            e.k32(member_shift);
            e.op(W.i32_shr_u);
            e.k32(max_members - 1);
            e.op(W.i32_and);
        }

        fn emitMembers(e: *Emit, cpu: *Cpu, rg: *Region) void {
            rg.flat_plan = .{};
''')
    before('                for (mops) |mo| {\n                    if (!I.supported(mo)) break;\n                    if (I.indirect(mo)) {',
           '''                var pc = mb.pc;
''')
    after('                    if (I.indirect(mo)) {\n                        for (0..k) |pi| needs_poll[pi] = true;', '''
                        if (!e.v2) rg.flat_plan.indirect(m);''')
    before('                    for (I.targets(mo, mb)) |t| if (t) |tpc| if (rg.memberAt(tpc)) |tm| {\n                        const tp = pos_of[tm];\n                        if (tp >= 0', '''                    if (!e.v2) {
                        if (I.family(mo.h) == .none) {
                            if (rg.memberAt(pc +% 4)) |dest| rg.flat_plan.edge(m, dest);
                        }
                        pc = I.nextPc(mo, pc);
                    }
''')
    before('                        if (tp >= 0 and tp <= @as(i16, @intCast(src_pos))) {', '''                        if (!e.v2) {
                            rg.flat_plan.edge(m, tm);
                            if (mo.h == .bl) rg.flat_plan.edge(m, m);
                        }
''')
    before('            // Enforce <= 48 insns max forward distance between polls', '''            if (!e.v2) {
                if (!rg.flat_plan.backward and k == 1) {
                    // Already checked and charged by the external caller.
                    emitMember(e, cpu, rg, 0);
                    return;
                }
                if (rg.flat_plan.backward) {
                    flatIndex(e);
                    e.op(W.i64_ext_u);
                    e.set(l_next);
                    e.k64(1);
                    e.get(l_next);
                    e.op(W.i64_shl);
                    e.set(l_g);
                    e.get(l_next);
                    e.k64(1);
                    e.op(W.i64_shl);
                    e.k64(1);
                    e.op(W.i64_or);
                    e.set(l_next);
                }
            }
''')
    before('            e.open(W.loop, W.void_t);\n            rg.top = e.nest;', '''            if (!e.v2 and !rg.flat_plan.backward) {
                // Initial entries jump straight to the body. A forward
                // transfer branches to a second label only at its targets.
                // No dispatch loop, l_next or checked-member bitset.
                rg.list_len = @intCast(k);
                var body_depth: [max_members]u32 = undefined;
                var m = k;
                while (m != 0) {
                    m -= 1;
                    e.open(W.block, W.void_t);
                    body_depth[m] = e.nest;
                    if (rg.flat_plan.incoming & v26.FlatPlan.bit(m) != 0) {
                        e.open(W.block, W.void_t);
                        rg.checked_depth[m] = e.nest;
                    }
                }
                flatIndex(e);
                e.op(W.br_table);
                e.uleb(k);
                for (0..k) |idx| e.uleb(e.nest - body_depth[idx]);
                e.uleb(e.nest - body_depth[k - 1]);
                for (0..k) |idx| {
                    rg.cur_pos = @intCast(idx);
                    if (rg.flat_plan.incoming & v26.FlatPlan.bit(idx) != 0) {
                        e.close();
                        checkedEntry(e, rg, idx, needs_poll[idx]);
                    }
                    e.close();
                    emitMember(e, cpu, rg, idx);
                }
                return;
            }

''')
    replace('''            e.k64(m);
            e.set(l_cur);

            // A self-loop''', '''            if (e.v2 or rg.flat_plan.incoming != 0) {
                e.k64(m);
                e.set(l_cur);
            }

            // A self-loop''')
    before('            if (self_loop and b.ninsn >= 4 and b.ninsn <= 16 and comptime @hasDecl(I.cm, "l_pcnt")) {', '''            if (!e.v2 and !self_loop and rg.flat_plan.loops & v26.FlatPlan.bit(m) == 0) {
                emitMemberOps(e, cpu, rg, m, b, all, u, false, 0, 40);
                return;
            }
''')
    # Keep the op, generation, budget and interrupt checks. A forward-only
    # target can be entered at most once, so caching the result is redundant.
    replace('''            e.get(l_g);
            e.k64(bit);
            e.op(W.i64_and);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);''', '''            const cache_check = e.v2 or rg.flat_plan.backward;
            if (cache_check) {
                e.get(l_g);
                e.k64(bit);
                e.op(W.i64_and);
                e.op(W.i64_eqz);
                e.open(W.@"if", W.void_t);
            }''')
    replace('''            e.get(l_g);
            e.k64(bit);
            e.op(W.i64_or);
            e.set(l_g);
            e.close();''', '''            if (cache_check) {
                e.get(l_g);
                e.k64(bit);
                e.op(W.i64_or);
                e.set(l_g);
                e.close();
            }''')

# The native suite exercises the same helpers. The wasm64 suite additionally
# drives real emitted code and can delay/cancel a host installation in tests.
test_file = Path('kw-v26-opt-test.zig')
test_source = test_file.read_text()
(target / test_file.name).write_text(test_source)
tests = target / 'src/a64/jit'
(tests / test_file.name).write_text(test_source.replace('src/emu/kwv26.zig', '../../emu/kwv26.zig'))
with (tests / 'tests.zig').open('a') as f:
    f.write('''
comptime {
    if (jc.enabled) _ = @import("kw-v26-opt-test.zig").Integration(mach, tier, jc, @import("emit.zig").C, &hook);
}
''')
if shadow or recipes:
    after('extern "unkernel" fn kw_host_jit_free(slot: u32) void;', '''
const install_host = if (builtin.is_test) @import("../a64/jit/kw-v26-opt-test.zig").Host else struct {
    const submit = kw_host_jit_compile;
    const release = kw_host_jit_free;
};''')
    replace('    kw_host_jit_free(tableSlot(i));', '    install_host.release(tableSlot(i));')
    replace('const r = kw_host_jit_compile(&st.buf, len, tableSlot(i), cflags);',
            'const r = install_host.submit(&st.buf, len, tableSlot(i), cflags);')

core.write_text(source)
print(f'Applied kw-v26-opt (shadow_grow={shadow}, shared_recipes={recipes}, flat_opt={flat}) to {target}')
