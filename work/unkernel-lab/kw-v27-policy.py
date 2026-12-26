# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v27 compile policy: what the engine compiles, when, and what it keeps.

  KW_V27_...=0|1 python3 kw-v27-policy.py <kwemu tree>

Run from a directory with the lab patches, on a tree patched by kw-v26-opt.py
(and kw-v26-baseline.py, and kw-v27-leaf.py if that is used), before
kw-v26-emitter.py, whose stamp covers every source file; before or after
kw-v27-codegen.py. With all flags 0 the generated engine code is v26's.

KW_V27_SAFE_GROW=1       nothing ever enters a stub. A region belongs to its
    members only once its code is in the table: until then a grown region's
    parent runs on, and new members are interpreted at full speed. A host
    that installs asynchronously can do so only while the CPU yields, so the
    kernel calls kw_poll_jit_installs() after a yield (kw-v27-linux.py) and
    kw_run() polls nothing. Without that call growth works as in v26.
KW_V27_DENSITY_GATE=1    a region that would run fewer than KW_V27_MIN_INSNS
    (16) guest instructions per entry stays interpreted, and page batches
    leave such blocks out. Entries from code that is compiled, or gets hot as
    well, cost nothing and do not count.
KW_V27_SELECTIVE_ADMIT=0 a dense block may compile after a part of the
    countdown (kw_set_admit; off until the kernel sets it), at most 4 per
    yield, 8 in flight, and none once half the pool is in use.
KW_V27_SLIDE=0           the nursery is a ring that keeps the decoded blocks
    that still run, instead of dropping all of them when it is full; and
    blocks that share a set of the block table may use the next set too.

struct kw_cpu keeps its size (KW_CPU_SIZE), and imports and exports stay.
"""
import os
from pathlib import Path
import sys


def flag(name, default):
    value = os.environ.get('KW_V27_' + name, default)
    if value not in ('0', '1'):
        raise ValueError(f'KW_V27_{name} must be 0 or 1')
    return value == '1'


flags = {
    'safe_grow': flag('SAFE_GROW', '1'),
    'density': flag('DENSITY_GATE', '1'),
    'admit': flag('SELECTIVE_ADMIT', '0'),
    'slide': flag('SLIDE', '0'),
}
min_insns = int(os.environ.get('KW_V27_MIN_INSNS', '16'))
if not 1 <= min_insns <= 64:
    raise ValueError('KW_V27_MIN_INSNS must be 1..64')

tree = Path(sys.argv[1]).resolve()
here = Path(__file__).resolve().parent
if (tree / 'src/jit-emitter.zig').exists():
    raise ValueError('Apply kw-v26-emitter.py after kw-v27-policy.py')
helpers = (tree / 'src/emu/kwv26.zig').read_text()
if 'shadow = false' not in helpers or 'recipes = false' not in helpers:
    raise ValueError('KW_V27_SAFE_GROW replaces KW_V26_SHADOW_GROW and KW_V26_SHARED_RECIPES: leave both 0')


def edit(rel, replacements):
    p = tree / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


(tree / 'src/emu/kwv27_policy.zig').write_text('''// SPDX-License-Identifier: GPL-2.0-only
//! Flags and limits of the v27 compile policy (kw-v27-policy.py), and the
//! regions that wait for their code.
''' + ''.join(f'pub const {k} = {str(v).lower()};\n' for k, v in flags.items()) + f'''
/// Fewest guest instructions per entry from interpreted code that pay for
/// the way into compiled code and back.
pub const min_insns = {min_insns};
''' + '''/// While a block counts down, BlockState.hits has `entry` for each time it
/// was entered from code that stays interpreted, and (admit) how often it was
/// entered at all, up to 7, in the low bits.
pub const visits = density or admit;
pub const entry = 8 * min_insns;
/// Regions are listed until their code is in the table.
pub const track = safe_grow or admit;
/// Selective admission: compiles per poll, and regions without code yet.
pub const admit_burst = 4;
pub const admit_inflight = 8;

/// The regions the host has taken but not installed. Zeroed memory is the
/// empty list.
pub const Installs = extern struct {
    /// Pool entries: of the region, and of the one it replaces (+ 1, 0:
    /// none); how many polls found no code yet.
    pub const Entry = extern struct { child: u16, parent: u16, age: u32 };
    /// The host has at most 128 compiles in flight.
    at: [128]Entry,
    n: u32,
    /// The kernel polls (kw_poll_jit_installs).
    polled: bool,

    pub fn push(q: *Installs, child: usize, parent: ?usize) bool {
        if (q.n == q.at.len) return false;
        q.at[q.n] = .{ .child = @intCast(child), .parent = if (parent) |p| @intCast(p + 1) else 0, .age = 0 };
        q.n += 1;
        return true;
    }

    /// Pool entry i is free: it neither waits nor will be replaced.
    pub fn forget(q: *Installs, i: usize) void {
        var k = q.n;
        while (k != 0) {
            k -= 1;
            if (q.at[k].child == i) {
                q.n -= 1;
                q.at[k] = q.at[q.n];
            } else if (q.at[k].parent == i + 1) q.at[k].parent = 0;
        }
    }

    /// Pool entry i waits for its code, or for the region that replaces it.
    pub fn has(q: *const Installs, i: usize) bool {
        for (q.at[0..q.n]) |e| if (e.child == i or e.parent == i + 1) return true;
        return false;
    }
};
''')

edit('src/emu/jitcore.zig', [
    ('pub const v26 = @import("kwv26.zig");\n',
     '''pub const v26 = @import("kwv26.zig");
pub const policy = @import("kwv27_policy.zig");
'''),
    ('extern "unkernel" fn kw_host_jit_free(slot: u32) void;\n',
     '''extern "unkernel" fn kw_host_jit_free(slot: u32) void;
const install_host = if (builtin.is_test) @import("../a64/jit/kw-v27-policy-test.zig").Host else struct {
    const submit = kw_host_jit_compile;
    const release = kw_host_jit_free;
};

/// The host's compile. `keep`: the region that this one replaces runs on
/// until then, so the host may take its time, as for an upgrade in place.
const Submit = struct {
    keep: bool,
    fn call(s: Submit, ptr: [*]const u8, len: usize, slot: u32, flags: u32) i32 {
        return install_host.submit(ptr, len, slot, if (s.keep) flags | compile_keep_live else flags);
    }
};
'''),
    ('    buf: [buf_size]u8,\n',
     '''    buf: [buf_size]u8,
    installs: if (policy.track) policy.Installs else extern struct {},
    /// Selective admission (`setAdmit`): instructions a dense block counts
    /// before it may compile, and how many may until the next `poll`.
    admit: if (policy.admit) u32 else extern struct {},
    tokens: if (policy.admit) u32 else extern struct {},
    /// Instructions that the block interpreted last had counted: 0 after an
    /// entry of kw_run, the most after compiled code.
    from: if (policy.visits) u32 else extern struct {},
'''),
    ('fn Stub(comptime id: u32) type {\n',
     '''/// What every stub does. `slotInstalled` calls one with cpu = 0.
noinline fn stubResult(cpu: u64, jl: u64, id: u32) u64 {
    if (cpu != 0) {
        const p: *volatile u32 = @ptrFromInt(cpu + jit_off + @offsetOf(State, "last_stub"));
        p.* = id;
    }
    return jl << 8;
}

/// Whether pool entry i holds code: f(x, 0, irqp, jl) of a module returns 0
/// at once, a stub hands jl back.
pub noinline fn slotInstalled(i: usize) bool {
    return pool[i](0, 0, 0, 1) == 0;
}

fn Stub(comptime id: u32) type {
'''),
    ('            const off = @offsetOf(Cpu, "priv") + @offsetOf(@FieldType(Cpu, "priv"), "jit") + @offsetOf(State, "last_stub");\n',
     '''            if (policy.track) return stubResult(cpu, jl, id);
            const off = @offsetOf(Cpu, "priv") + @offsetOf(@FieldType(Cpu, "priv"), "jit") + @offsetOf(State, "last_stub");
'''),
    ('    st.live_slots = 0;\n',
     '''    st.live_slots = 0;
    if (policy.track) st.installs.n = 0;
'''),
    ('    st.region_max = max_members;\n',
     '''    st.region_max = max_members;
    if (policy.admit) st.admit = std.math.maxInt(u32);
'''),
    ('''        keep.jx.st = s + loss;
''',
     '''        keep.jx.st = s + loss;
        if (policy.visits) keep.jx.hits -= (keep.jx.hits >> 4) & ~@as(u32, 7);
'''),
    ('''/// Block-table replacement (kwemu lookupSlow): of a set's two ways, the one
''',
     '''/// kwemu lookupSlow, v27: a new block is about to take block-table entry
/// `own`. It goes to the next set instead (lookupSlow looks in both) if the
/// block that loses its entry there is worth less.
/// shortcut: `candidate` looks in a block's own set only, so no region takes
/// a block of the next set along; look in both if exits to such blocks show
/// up in profiles.
pub fn spill(cpu: *Cpu, own: usize) usize {
    const mine = worth(cpu, own);
    if (mine == 0) return own;
    const next = (own ^ 2) & ~@as(usize, 1);
    const i = next + @intFromBool(worth(cpu, next + 1) < worth(cpu, next));
    return if (worth(cpu, i) < mine) i else own;
}

/// 0 if entry i of the block table is free to take: its block has counted
/// little and was not decoded just now (in the last 64th of a lap). Blocks
/// that take turns in a set never count far.
fn worth(cpu: *Cpu, i: usize) u32 {
    const p = &cpu.priv;
    const b = &p.blocks[i];
    const heat = heatOf(cpu, b);
    if (heat >= p.jit.threshold >> 4) return heat;
    if (b.pc == std.math.maxInt(u64) or b.op >= p.nursery) return 0;
    const age = if (b.op <= p.ops_used) p.ops_used - b.op else p.ops_used + p.old_end - b.op;
    return if (age < p.nursery >> 6) heat | 1 else 0;
}

/// `jx` of a block whose region waits for its code: interpreted without
/// counting, and in no other new region (`candidate`).
const held: BlockState = .{ .st = never, .hits = std.math.maxInt(u32) };
fn isHeld(b: *const Block) bool {
    return policy.safe_grow and b.jx.st == never and b.jx.hits == held.hits;
}

/// Block-table replacement (kwemu lookupSlow): of a set's two ways, the one
'''),
    ('''    if (b.pc == std.math.maxInt(u64)) return 0;
    const s = b.jx.st;
''',
     '''    if (b.pc == std.math.maxInt(u64)) return 0;
    if (isHeld(b)) return std.math.maxInt(u32);
    const s = b.jx.st;
'''),
    ('''    for (&st.members[i]) |*m| {
        if (m.* == 0) continue;
        const b = &cpu.priv.blocks[m.* - 1];
        if (slotOf(b) == i + 1) b.jx.st = st.threshold; // recompiled when hot again
''',
     '''    if (policy.track) st.installs.forget(i);
    for (&st.members[i], 0..) |*m, k| {
        if (m.* == 0) continue;
        const b = &cpu.priv.blocks[m.* - 1];
        if (slotOf(b) == i + 1 or (isHeld(b) and b.op == st.member_op[i][k])) {
            b.jx.st = st.threshold; // recompiled when hot again
            if (policy.safe_grow or policy.visits) b.jx.hits = 0;
        }
'''),
    ('    kw_host_jit_free(tableSlot(i));\n', '    install_host.release(tableSlot(i));\n'),
    ('''/// A block is about to be overwritten: drop its code. A region with other
''',
     '''/// Block b is about to be overwritten, or to lose its ops. A region that waits
/// for its code goes with the last member that is still the same decode, and
/// the host need not compile it any more.
noinline fn abandon(cpu: *Cpu, b: *const Block) void {
    const st = &cpu.priv.jit;
    const own = blockIndex(cpu, b) + 1;
    var k = st.installs.n;
    while (k != 0) {
        k -= 1;
        const i = st.installs.at[k].child;
        var mine = false;
        const others = for (st.members[i], st.member_op[i]) |m, op| {
            if (m == 0 or cpu.priv.blocks[m - 1].op != op) continue;
            if (m != own) break true;
            mine = true;
        } else false;
        if (mine and !others) freeSlot(cpu, i, .other);
    }
}

/// A block is about to be overwritten: drop its code. A region with other
'''),
    ('''pub inline fn drop(cpu: *Cpu, b: *Block) void {
''',
     '''pub inline fn drop(cpu: *Cpu, b: *Block) void {
    if (policy.safe_grow and (isHeld(b) or b.jx.st >= compiled)) abandon(cpu, b);
'''),
    ('''pub fn evict(cpu: *Cpu, b: *Block) void {
''',
     '''pub fn evict(cpu: *Cpu, b: *Block) void {
    if (policy.safe_grow) abandon(cpu, b);
'''),
    ('''        b.jx.st = cpu.priv.jit.threshold;
''',
     '''        b.jx.st = cpu.priv.jit.threshold;
        if (policy.visits) b.jx.hits = 0;
'''),
    ('''    var any = false;
''',
     '''    if (policy.safe_grow and cpu.priv.jit.installs.has(i)) return true;
    var any = false;
'''),
    ('''/// A free pool entry, evicting one (clock, second chance) if none is free.
''',
     '''/// Room for a grown region next to the one it replaces.
inline fn roomy(st: *const State) bool {
    return st.live_slots < npool - 256;
}

/// A free pool entry for it. The clock (`allocSlot`) evicts what it meets
/// first, also with entries free further on: maybe the one it replaces.
fn allocBeside(st: *State) usize {
    while (st.owner[st.hand] != 0) st.hand = (st.hand + 1) % npool;
    const i = st.hand;
    st.hand = (i + 1) % npool;
    return i;
}

/// The region in pool entry i takes no further members.
fn closeRegion(st: *State, i: usize) void {
    st.page[i] |= page_closed;
    st.grow_mult[i] = 0;
}

/// The host has taken the region in pool entry i, which replaces `parent`.
/// It becomes its members' home now if its code is in the table, else when
/// `poll` finds it there.
fn settle(cpu: *Cpu, i: usize, parent: ?usize) void {
    const st = &cpu.priv.jit;
    // Without polls, or with the list full, the members enter the stub (v26).
    const wait = st.installs.polled and !slotInstalled(i) and st.installs.push(i, parent);
    if (!policy.safe_grow) return;
    if (!wait) return promote(cpu, i, parent);
    for (st.members[i]) |m| {
        if (m == 0) continue;
        const b = &cpu.priv.blocks[m - 1];
        if (b.jx.st < compiled) b.jx = held;
    }
}

/// Make the region in pool entry i the home of its members that are still
/// the same decode and have none, or `parent`, which goes once it is empty.
fn promote(cpu: *Cpu, i: usize, parent: ?usize) void {
    const st = &cpu.priv.jit;
    var homes = false;
    for (st.members[i], st.member_op[i], 0..) |m, op, k| {
        if (m == 0) continue;
        const b = &cpu.priv.blocks[m - 1];
        if (b.op != op) continue;
        if (b.jx.st >= compiled and (parent == null or slotOf(b) != parent.? + 1)) continue;
        b.jx = .{ .st = memberSt(i, k) | ref_bit };
        homes = true;
    }
    if (parent) |p| {
        const left = for (st.members[p]) |m| {
            if (m != 0 and slotOf(&cpu.priv.blocks[m - 1]) == p + 1) break true;
        } else false;
        // Code finds the member it is entered at by the index in the block's
        // `st`: a chain entry from a moved block to p would run another one.
        if (left) bumpSlotGen(cpu, p) else freeSlot(cpu, p, .grow);
    }
    if (!homes) freeSlot(cpu, i, .other);
}

/// The kernel, after this CPU's event loop ran (kw_poll_jit_installs): only
/// then can a compile the host did not finish in the call have reached the
/// table.
pub fn poll(cpu: *Cpu) void {
    if (!policy.track) return;
    const st = &cpu.priv.jit;
    const q = &st.installs;
    q.polled = true;
    if (policy.admit) st.tokens = policy.admit_burst;
    // Removal moves the last entry, seen already, into the free place.
    var k = q.n;
    while (k != 0) {
        k -= 1;
        const e = &q.at[k];
        const i: usize = e.child;
        const parent: ?usize = if (e.parent != 0) e.parent - 1 else null;
        if (slotInstalled(i)) {
            q.n -= 1;
            e.* = q.at[q.n];
            if (policy.safe_grow) promote(cpu, i, parent);
        } else if (e.age == 4096) {
            // Seconds have passed: the host lost it (it reports no failure of
            // a compile it has taken). The members count again.
            freeSlot(cpu, i, .other);
            if (parent) |p| closeRegion(st, p);
            st.fails += 1;
        } else e.age += 1;
    }
}

/// Let dense blocks compile after `insns` instructions on this CPU (0: only
/// at the threshold).
pub fn setAdmit(cpu: *Cpu, insns: u32) void {
    if (policy.admit) cpu.priv.jit.admit = if (insns == 0) std.math.maxInt(u32) else @max(insns, 16384);
}

/// What is left of the countdown where a block may compile early (0: never).
inline fn admitAt(st: *const State) u32 {
    return if (policy.admit) st.threshold -| st.admit else 0;
}

/// Instructions the interpreter may run in b's self-loop before `ready` has
/// to see b again.
pub inline fn countLeft(cpu: *Cpu, b: *const Block) u32 {
    const s = @min(b.jx.st, cpu.priv.jit.threshold);
    const at = admitAt(&cpu.priv.jit);
    return if (s >= at) s - at else s;
}

/// Whether counting block b, at that point, may compile now.
noinline fn admissible(cpu: *Cpu, b: *const Block) bool {
    const st = &cpu.priv.jit;
    if (st.tokens == 0 or st.installs.n >= policy.admit_inflight) return false;
    if (st.evictions != 0 or st.live_slots >= npool / 2) return false;
    // A loop that ran long once may never run again.
    if (b.jx.hits & 7 < 4) return false;
    st.tokens -= 1;
    return true;
}

/// A free pool entry, evicting one (clock, second chance) if none is free.
'''),
    ('''    /// Member being emitted.
    cur: usize = 0,
''',
     '''    /// v27. of: the pool entry that this region replaces once it is
    /// installed; grown, exit: it is a region of the pool with blocks added /
    /// with the target of a hot exit added.
    shadow: if (policy.safe_grow or policy.visits) struct { of: ?usize = null, grown: bool = false, exit: bool = false } else struct {} = .{},
    /// Member being emitted.
    cur: usize = 0,
'''),
    ('''        if (st.owner[i] == 0 or st.page[i] != b.pc >> 12) continue;
''',
     '''        if (st.owner[i] == 0 or st.page[i] != b.pc >> 12) continue;
        if (policy.safe_grow and st.installs.has(i)) continue;
'''),
    ('''            gatherRegion(cpu, b, &rg);
            install(cpu, &rg, b.pc >> 12, null);
''',
     '''            gatherRegion(cpu, b, &rg);
            // Selective admission: b has not counted to the end.
            const early = policy.admit and b.jx.st > b.ninsn;
            if (policy.visits and (policy.density or early) and sparse(cpu, &rg)) {
                // Judged again later, when its callers may be compiled. Half
                // the count stays: old entries fade, and the block keeps its
                // place in the table (`victim`).
                if (!early) b.jx = .{ .st = @max(1, st.threshold / 2), .hits = b.jx.hits / 2 };
                return windowClose(cpu);
            }
            install(cpu, &rg, b.pc >> 12, null);
'''),
    ('''        /// Super-page batch compile triggered when a 4 KiB page's aggregate
''',
     '''        /// Whether the region gathered for member 0 is not worth its entries:
        /// they come from code that stays interpreted (`ready`), and fewer
        /// than `min_insns` instructions follow each. Other members of that
        /// kind are left out if they lead to none of the rest, or if the
        /// others would be refused for them. Doubt says no.
        /// shortcut: a pass that a side exit ends early counts in full, count
        /// the refund (tier.zig, `.side`) if such blocks show up in profiles.
        noinline fn sparse(cpu: *Cpu, rg: *Region) bool {
            const th = cpu.priv.jit.threshold;
            // A short countdown says little, and a region that was freed to
            // be grown has to come back.
            if (th < 16384 or (rg.shadow.grown and rg.shadow.of == null)) return false;
            var out: u32 = 0;
            var weak: u32 = 0;
            var sum: i64 = 0;
            for (0..rg.n) |m| {
                const b = rg.block(m);
                if (b.jx.st >= th) continue; // compiled, or not counted yet
                const gain = @as(i64, 8) * (th - b.jx.st) - b.jx.hits;
                const bit = @as(u32, 1) << @intCast(m);
                if (gain < 0) switch (leads(cpu, rg, b)) {
                    .nowhere => {
                        out |= bit;
                        continue;
                    },
                    .inside => weak |= bit,
                    .compiled => continue, // which it would enter anyway
                };
                sum += gain;
            }
            if (sum < 0) {
                // A long block is worth its entries, theirs into it included.
                if (rg.block(0).ninsn < policy.min_insns) return true;
                out |= weak;
            }
            if (out & 1 != 0) return true;
            var kept: usize = 0;
            for (0..rg.n) |m| {
                if (out >> @intCast(m) & 1 != 0) continue;
                rg.idx[kept] = rg.idx[m];
                kept += 1;
            }
            rg.n = kept;
            return false;
        }

        /// Where the direct branches of block b of region rg lead.
        fn leads(cpu: *Cpu, rg: *const Region, b: *const Block) enum { nowhere, inside, compiled } {
            var inside = false;
            for (I.ops(cpu, b)) |o| {
                for (I.targets(o, b)) |t| {
                    const pc = t orelse continue;
                    if (pc == b.pc) continue;
                    for (cpu.priv.blocks[kwemu.blockSet(pc)..][0..2]) |*c| {
                        if (c.pc == pc and c.jx.st >= compiled and current(cpu, c)) return .compiled;
                    }
                    inside = inside or rg.memberAt(pc) != null;
                }
            }
            return if (inside) .inside else .nowhere;
        }

        /// Super-page batch compile triggered when a 4 KiB page's aggregate
'''),
    ('''                st.page_compiles += 1;
''',
     '''                // Its blocks go on counting, each for itself.
                if (policy.density and sparse(cpu, &rg)) return windowClose(cpu);
                st.page_compiles += 1;
'''),
    ('''            const hot = grow == null;
''',
     '''            const hot = grow == null and !(policy.safe_grow and rg.shadow.exit);
'''),
    ('''            // Canonical PC-sorted member order for fresh/freed regions (keep_live
''',
     '''            if (policy.safe_grow and !keep_live and roomy(st)) if (grow) |g| {
                // As `gatherRegion` grows one: g runs on until `promote`. With
                // `grow` null nothing below (or in `offload`) frees it.
                if (st.owner[g] != 0) rg.shadow.of = g;
                rg.shadow.exit = true;
                return install(cpu, rg, page, null);
            };
            // Canonical PC-sorted member order for fresh/freed regions (keep_live
'''),
    ('''                        closed = true;
                        if (grow) |g| {
''',
     '''                        closed = true;
                        if (policy.safe_grow and rg.shadow.exit) {
                            if (rg.shadow.of) |g| closeRegion(st, g);
                            return;
                        }
                        if (grow) |g| {
'''),
    ('''                var home = false;
''',
     '''                var home = policy.safe_grow and rg.shadow.of != null;
'''),
    ('                const slot_i = allocSlot(cpu);\n',
     '                const slot_i = if (policy.safe_grow and rg.shadow.of != null) allocBeside(st) else allocSlot(cpu);\n'),
    ('const r = kw_host_jit_compile(&st.buf, len, tableSlot(i), cflags);',
     # The emitter makes its call the same way, up to the first parenthesis before &st.buf.
     'const r = (Submit{ .keep = policy.safe_grow and st.installs.polled and rg.shadow.of != null }).call(&st.buf, len, tableSlot(i), cflags);'),
    ('''                    st.grow_mult[i] = 0;
                } else if (hot) {
''',
     '''                    st.grow_mult[i] = 0;
                } else if (policy.safe_grow and rg.shadow.of != null) {
                    // That one runs on as it is, and b tries again without it.
                    closeRegion(st, rg.shadow.of.?);
                    if (hot) b.jx = .{ .st = st.threshold };
                } else if (hot) {
'''),
    ('''            if (!keep_live) st.live_slots += 1;
''',
     '''            // Making room (tenured ring, pool) may have freed it meanwhile.
            const parent: ?usize = if (policy.safe_grow and rg.shadow.of != null and st.owner[rg.shadow.of.?] != 0) rg.shadow.of else null;
            if (policy.safe_grow and rg.shadow.exit) st.exit_grows += 1;
            if (!keep_live) st.live_slots += 1;
'''),
    ('''                    if (x.jx.st < compiled) x.jx.st = memberSt(i, m) | ref_bit;
''',
     '''                    if (policy.safe_grow) continue; // `settle`
                    if (x.jx.st < compiled) {
                        x.jx.st = memberSt(i, m) | ref_bit;
                        if (policy.visits) x.jx.hits = 0;
                    }
'''),
    ('''            st.members_total += rg.n;
            st.compiles += 1;
''',
     '''            st.members_total += rg.n;
            st.compiles += 1;
            if (policy.track and !keep_live) settle(cpu, i, parent);
'''),
    ('''            if (b.jx.st < compiled or b.jx.st & slot_mask == s) return false;
''',
     '''            if (policy.visits and b.jx.st < compiled) cpu.priv.jit.from = std.math.maxInt(u32);
            if (b.jx.st < compiled or b.jx.st & slot_mask == s) return false;
'''),
    ('''            b.jx.hits = 0;
            // Already a member with this decode: the region stopped before it
''',
     '''            b.jx.hits = 0;
            // s is about to be replaced. (Counted all the same: compiled code
            // leaves at every exit once the count is reached.)
            if (policy.safe_grow and st.installs.has(s)) return false;
            // Already a member with this decode: the region stopped before it
'''),
    ('''            if (s > th) s = th;
''',
     '''            if (s > th) {
                s = th;
                if (policy.visits) b.jx.hits = 0;
            }
'''),
    ('''                b.jx.st = s - b.ninsn;
''',
     '''                if (policy.visits) {
                    // Code that counts min_insns times slower than b will not
                    // be compiled with it. (Slower only for being shorter: then
                    // b has min_insns instructions itself.)
                    const heat = th - s;
                    var hits = b.jx.hits;
                    hits +%= if (@as(u64, st.from) * policy.min_insns < heat) policy.entry else 0;
                    if (policy.admit) hits += @intFromBool(hits & 7 != 7);
                    st.from = heat;
                    b.jx = @bitCast(@as(u64, hits) << 32 | (s - b.ninsn)); // one store
                } else b.jx.st = s - b.ninsn;
                if (policy.admit) {
                    const at = admitAt(st);
                    if (s >= at and s - b.ninsn < at and admissible(cpu, b)) {
                        if (compile(cpu, b)) return .again;
                        return if (b.jx.st >= compiled) .compiled else .interp;
                    }
                }
'''),
    ('''                freeSlot(cpu, i, .grow);
                st.grows += 1;
''',
     '''                if (policy.safe_grow and roomy(st)) rg.shadow.of = i else freeSlot(cpu, i, .grow);
                if (policy.visits) rg.shadow.grown = true;
                st.grows += 1;
'''),
])

edit('src/a64/tier.zig', [
    ('''    _ = epochCheck(cpu); // an exception return: a context synchronisation
''',
     '''    _ = epochCheck(cpu); // an exception return: a context synchronisation
    if (jc.enabled and jc.policy.visits) cpu.priv.jit.from = 0;
'''),
    ('cap = @min(left, @min(blk.jx.st, cpu.priv.jit.threshold));',
     'cap = @min(left, if (jc.policy.admit) jc.countLeft(cpu, blk) else @min(blk.jx.st, cpu.priv.jit.threshold));'),
])

edit('src/a64/run.zig', [
    ('''    @export(&kw_set_shared_fast, .{ .name = "kw_set_shared_fast" });
''',
     '''    @export(&kw_set_shared_fast, .{ .name = "kw_set_shared_fast" });
    @export(&kw_poll_jit_installs, .{ .name = "kw_poll_jit_installs" });
    @export(&kw_set_admit, .{ .name = "kw_set_admit" });
'''),
    ('''fn kw_bump_tlb_epoch() callconv(.c) void {
''',
     '''fn kw_poll_jit_installs(cpu: *Cpu) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.poll(cpu);
}
fn kw_set_admit(cpu: *Cpu, insns: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setAdmit(cpu, insns);
}
fn kw_bump_tlb_epoch() callconv(.c) void {
'''),
])

edit('include/kw_emu.h', [
    ('''void kw_set_shared_fast(struct kw_cpu *cpu, uint32_t thresh);
''',
     '''void kw_set_shared_fast(struct kw_cpu *cpu, uint32_t thresh);
/* The host's event loop ran on this CPU: use the code it installed. */
void kw_poll_jit_installs(struct kw_cpu *cpu);
/* Let dense blocks compile after insns instructions (0: at the threshold). */
void kw_set_admit(struct kw_cpu *cpu, uint32_t insns);
'''),
])

# The block cache keeps v26's text unless the ring is on.
seen = '''        const heat: u32 = if (jc.enabled and b.pc == pc and b.host == host and b.jx.st < jc.compiled) b.jx.st else jc.never;
'''
cache = []
if flags['density'] or flags['admit']:
    cache += [
        (seen, seen + '        const seen: u32 = if (jc.enabled) b.jx.hits else 0;\n'),
        (' b.jx.st = heat;\n', ' b.jx = .{ .st = heat, .hits = seen };\n'),
    ]
if flags['slide']:
    cache += [
        ('''    ops: [nops]Slot,
''',
         '''    ops: [nops]Slot,
    /// What the nursery's last lap left ahead of ops_used (`retire`).
    old_next: u64,
    old_end: u64,
'''),
        ('''        self.clearMarks();
        self.priv.ops_used = 0;
''',
         '''        self.clearMarks();
        self.priv.old_next = 0;
        self.priv.old_end = 0;
        self.priv.ops_used = 0;
'''),
        ('''    pub noinline fn resetNursery(self: *Cpu) void {
''',
         '''    pub fn resetNursery(self: *Cpu) void {
        self.sweep(false);
        self.priv.old_next = 0;
        self.priv.old_end = 0;
    }

    /// Take the oldest record of the nursery. A record is one slot, {block
    /// index | its countdown then << 32, the next record's offset}, and the
    /// slots its block uses. If the block ran since, it moves down to the
    /// head and goes on (`keep`; returns true), at a fraction of what
    /// decoding it again costs. If not, it is dropped as `resetNursery` does.
    fn retire(self: *Cpu, keep: bool) bool {
        const p = &self.priv;
        const at = p.old_next;
        const r = p.ops[at];
        const b = &p.blocks[@as(u32, @truncate(r.lo))];
        p.old_next = r.hi;
        // Decoded again since, or copied to the tenured ring.
        if (b.op != at + 1) return false;
        if (jc.enabled and keep and b.jx.st != jc.never and b.jx.st < r.lo >> 32) {
            const to = p.ops_used;
            const size = r.hi - at;
            // Volatile, as in `tenure`: the wasm object must not import memmove.
            const ops: [*]volatile Slot = &p.ops;
            for (1..size) |k| ops[to + k] = ops[at + k];
            p.ops[to] = .{ .lo = @as(u32, @truncate(r.lo)) | @as(u64, b.jx.st) << 32, .hi = to + size };
            b.op = @intCast(to + 1);
            p.ops_used = to + size;
            return true;
        }
        b.op = op_gone;
        b.tgen = no_tgen;
        return false;
    }

    /// Room for a record of `slots` slots at the nursery's head: returns
    /// where its first slot, which the caller fills in, is.
    fn reserveDecode(self: *Cpu, comptime slots: usize) u64 {
        const p = &self.priv;
        std.debug.assert(p.nursery > slots);
        // Bounds a call, also when every block still runs.
        var keep: u32 = 8;
        while (true) {
            const until = p.ops_used + slots + 1;
            if (until > p.nursery) {
                // Every record starts at least slots + 1 before the end of the
                // nursery, so the lap before left none behind this point.
                std.debug.assert(p.old_next >= p.old_end);
                p.old_next = 0;
                p.old_end = p.ops_used;
                self.sweep(true);
            } else if (p.old_next < @min(until, p.old_end)) {
                keep -= @intFromBool(self.retire(keep != 0));
            } else break;
        }
        p.ops_used += 1;
        return p.ops_used - 1;
    }

    /// `resetNursery`, or (`keep`) its renewal of the code marks alone, once
    /// per lap: marks of code that is gone would send stores the slow way.
    noinline fn sweep(self: *Cpu, comptime keep: bool) void {
'''),
        ('''            if (bs[i].op < self.priv.nursery) {
                if (jc.enabled) std.debug.assert(bs[i].jx.st < jc.compiled);
''',
         '''            if (!keep and bs[i].op < self.priv.nursery) {
                if (jc.enabled) std.debug.assert(bs[i].jx.st < jc.compiled);
'''),
        ('''        for (self.priv.blocks[set..][0..2]) |*b| {
            // execHost checked''',
         '''        // A block may be in the next set instead (jitcore.zig, `spill`).
        for (0..4) |k| {
            const b = &self.priv.blocks[(set ^ (k & 2)) + (k & 1)];
            if (b.pc == pc and b.tgen == self.execGen(pc)) return b;
            // execHost checked'''),
        ('''        const way: usize = if (self.priv.blocks[set].pc == pc) 0 else if (self.priv.blocks[set + 1].pc == pc) 1 else blk: {
''',
         '''        const at: usize = for (0..4) |k| {
            const i = (set ^ (k & 2)) + (k & 1);
            if (self.priv.blocks[i].pc == pc) break i;
        } else blk: {
'''),
        ('''            break :blk w;
        };
        const b = &self.priv.blocks[set + way];
        if (self.priv.ops_used + D.max_slots > self.priv.nursery) self.resetNursery();
''',
         '''            break :blk if (jc.enabled) jc.spill(self, set + w) else set + w;
        };
        const b = &self.priv.blocks[at];
        const record = self.reserveDecode(D.max_slots);
'''),
        ('''        self.markCode(host & ~page_mask, b.mask);
        return b;
''',
         '''        self.priv.ops[record] = .{ .lo = at | (if (jc.enabled) @as(u64, b.jx.st) << 32 else 0), .hi = self.priv.ops_used };
        self.markCode(host & ~page_mask, b.mask);
        return b;
'''),
    ]
edit('src/emu/kwemu.zig', cache)

# zig test runs the test file at the tree's root; zig build test also runs its
# Integration against the real wasm64 JIT, with a host that can delay installs.
name = 'kw-v27-policy-test.zig'
source = (here / name).read_text()
(tree / name).write_text(source)
tests = tree / 'src/a64/jit'
(tests / name).write_text(source.replace('src/emu/kwv27_policy.zig', '../../emu/kwv27_policy.zig'))
with (tests / 'tests.zig').open('a') as f:
    f.write('''
comptime {
    if (jc.enabled) _ = @import("kw-v27-policy-test.zig").Integration(mach, tier, kwemu, jc);
}
''')

print(f'Applied kw-v27-policy ({", ".join(f"{k}={int(v)}" for k, v in flags.items())}, min_insns={min_insns}) to {tree}')
