# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v27 pillar 1: small leaf calls run inside the caller's block.

  python3 kw-v27-leaf.py <kwemu tree>   after kw-v26-opt.py and
                                        kw-v26-baseline.py, before
                                        kw-v27-policy.py (it changes lines that
                                        this looks for) and kw-v26-emitter.py
                                        (it hashes the tree)

KW_V27_LEAF_INLINE=1 (default)  Blocks.decode goes on through a direct branch
    to another page when a leaf is there: at most KW_V27_LEAF_MAX_INSNS (24)
    instructions up to a RET, or a BR or B that leaves it, with no call, trap,
    barrier or use of X30. A RET whose X30 the block itself set continues in
    the caller, and a branch island (ADRP, ADD, BR) is a direct branch. That
    covers the shared cache's `bl island -> objc_release_x19 -> ret` and
    `bl stub -> objc_msgSend`. One op per instruction as before, so counts,
    budgets and fault PCs need nothing new. A block does so after 8 passes: a second
    decode costs what about 11 passes gain, and most blocks of a boot run less often.
KW_V27_OBJC_FUSE=1 (default 0)  The interpreter runs the fast paths of
    objc_msgSend, objc_retain_xN and objc_release_xN in one step where every
    instruction word matches. The block keeps all their ops: they run whenever
    a fast path does not apply, and they are what the JIT compiles.
    Needs KW_V27_LEAF_INLINE=1 and a tree made with KW_V26_SUPEROPS=0.
Both 0: the tree is not touched, so it stays exactly v26.

Coherence: a block records each further page its code is on (kwemu.Leaf: exec
generation, host page, chunks, validation epoch) behind its raw words. These
pages get code marks and the global filter bit like the block's own. The first
far branch of every pass, interpreted or compiled, compares the generations
with the exec TLB. If one is stale, the records are brought up to date there and
then; if the code did change, the branch runs as the plain B or BL it is and the
block is decoded again.

Exec TLB: its set index takes in the address bits from 27 up. The shared cache has
a copy of objc_msgSend in every 128 MiB of code, all at offset 0x800, and a home
screen calls twelve of them. They all shared one set of two ways, so every record
of such a page would have gone stale at each change between frameworks.
"""
import os
from pathlib import Path
import re
import sys


def flag(name, default):
    value = os.environ.get('KW_V27_' + name, default)
    if value not in ('0', '1'):
        raise ValueError(f'KW_V27_{name} must be 0 or 1')
    return value == '1'


inline = flag('LEAF_INLINE', '1')
fuse = flag('OBJC_FUSE', '0')
insns = int(os.environ.get('KW_V27_LEAF_MAX_INSNS', '24'))
if not 1 <= insns <= 60:
    raise ValueError('KW_V27_LEAF_MAX_INSNS must be 1..60')
if fuse and not inline:
    raise ValueError('KW_V27_OBJC_FUSE=1 needs KW_V27_LEAF_INLINE=1')
if not inline:
    print('kw-v27-leaf: off, tree left as it is')
    sys.exit()

tree = Path(sys.argv[1]).resolve()
here = Path(__file__).resolve().parent


def edit(rel, replacements):
    p = tree / rel
    s = p.read_text()
    for before, after, *times in replacements:
        if s.count(before) != (times or [1])[0]:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---- block cache: the leaf records --------------------------------------------
edit('src/emu/kwemu.zig', [
    ('''const tlb_n = 1 << tlb_bits;
''', '''pub const tlb_n = 1 << tlb_bits;
/// The exec-TLB set of page `vpn`. Without the bits from 15 up, the shared cache's
/// copies of objc_msgSend (one per 128 MiB, at one offset) would share a set.
pub inline fn xset(vpn: u64) usize {
    return @intCast((vpn ^ (vpn >> 15)) & (tlb_n - 1));
}
'''),
    ('''            const i: usize = @intCast(vpn & (tlb_n - 1));
            const d: usize''', '''            const i = xset(vpn);
            const d: usize'''),
    ('''        const i: usize = @intCast(vpn & (tlb_n - 1));
        const add = host''', '''        const i = xset(vpn);
        const add = host'''),
    ('tlb_x[2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..]', 'tlb_x[2 * xset(vpn) ..]', 4),
    ('tlb_x[2 * @as(usize, @intCast((pc >> page_shift) & (tlb_n - 1))) ..]', 'tlb_x[2 * xset(pc >> page_shift) ..]'),
    ('const XTlb = extern struct {', 'pub const XTlb = extern struct {'),
    ('''    /// Bit 0: block is strictly linear (no in-page b_f/bl_f jumps) for fast validate().
''', '''    /// Bit 0: block is strictly linear (no in-page b_f/bl_f jumps) for fast validate().
    /// Bits 1..3: its number of `Leaf` records. Bit 4: `block_again`.
'''),
    ('''/// A page's code mark: `key` is the host page | 1, with the count of stores
''', '''/// Block.flags: it ends at a branch to another page and is in its first passes
/// (jitcore `countdown`). After these its tgen is `no_tgen`, and the lookup decodes
/// it again if a leaf is there.
pub const block_again: u8 = 1 << 4;

/// A further page that instructions of a block are on (an inlined leaf, a64
/// tier.zig). A block's records follow its raw words. `gen` is to this page what
/// `Block.tgen` is to the block's own.
pub const Leaf = extern struct {
    gen: u64,
    va: u64,
    host: u64,
    mask: u64,
    val_epoch: u32,
    /// Index of the block that the record belongs to.
    block: u32,
    _pad: u64 = 0,
};
pub const max_leaves = 7;
pub const leaf_slots = @sizeOf(Leaf) / @sizeOf(Slot);

/// A page's code mark: `key` is the host page | 1, with the count of stores
'''),
    # The decoder uses these for its leaf pages.
    ('    inline fn execHost(self: *Cpu, va: u64) core.Error!u64 {', '    pub inline fn execHost(self: *Cpu, va: u64) core.Error!u64 {'),
    ('    fn markCode(self: *Cpu, page: u64, mask: u64) void {', '    pub fn markCode(self: *Cpu, page: u64, mask: u64) void {'),
    ('''    /// Drop every decoded block and all compiled code (kw_cpu_init,
''', '''    /// The leaf records of `b`.
    pub fn leaves(self: *Cpu, b: *const Block) []Leaf {
        const at = self.opIndex(b.op) + b.n + (@as(usize, b.ninsn) + 3) / 4;
        return @as([*]Leaf, @ptrCast(&self.priv.ops[at]))[0 .. (b.flags >> 1) & 7];
    }

    /// Whether `gen` is the generation of a live exec-TLB entry of va's page
    /// (`lookupIn`'s test: generations are unique).
    pub inline fn genCurrent(self: *Cpu, va: u64, gen: u64) bool {
        const x = self.priv.tlb_x[2 * xset(va >> page_shift) ..][0..2];
        return gen == x[0].gen or gen == x[1].gen;
    }

    /// Bring the record of one leaf page up to date, as `lookupSlow` does for the
    /// block's own page. False: the page holds other instructions now. A page that
    /// cannot run at all is only not current: the branch to it then runs as a plain
    /// one and raises its fault.
    fn trustLeaf(self: *Cpu, comptime D: type, b: *const Block, l: *Leaf) bool {
        const host = self.execHost(l.va) catch {
            l.gen = no_tgen;
            return true;
        };
        noteGlobalCodePage(host);
        self.syncValEpoch();
        const ve = self.currentValEpoch(host);
        if (l.host != host or l.val_epoch != ve or !self.isMarkedAll(host, l.mask)) {
            if (!D.sameWords(self, b, l.va, host)) return false;
            self.markCode(host, l.mask);
        }
        l.host = host;
        l.val_epoch = ve;
        l.gen = self.execGen(l.va);
        return true;
    }

    /// `trustLeaf` in the middle of a pass of `b`, at its first far branch: an
    /// exec-TLB entry that another page took costs this and no lookup. False: run
    /// the branch as a plain one.
    pub fn retrust(self: *Cpu, comptime D: type, b: *const Block) bool {
        for (self.leaves(b)) |*l| if (!self.trustLeaf(D, b, l)) return false;
        // A mark made here may have taken the place of another's, even of b's own.
        for (self.leaves(b)) |*l| if (!self.genCurrent(l.va, l.gen)) return false;
        return self.isMarkedAll(b.host & ~page_mask, b.mask);
    }

    /// Look `b` up the slow way before it runs again: a generation of its own
    /// matches no exec-TLB entry and no other block (`no_tgen` would match the
    /// discarded ones in the JIT's `candidate`).
    pub fn distrust(self: *Cpu, b: *Block) void {
        b.tgen = self.newGen();
        if (jc.enabled) jc.invalidateChain(self);
    }

    /// Drop every decoded block and all compiled code (kw_cpu_init,
'''),
    ('''                _ = self.markChunks(bs[i].host & ~page_mask, bs[i].mask);
            } else {
''', '''                _ = self.markChunks(bs[i].host & ~page_mask, bs[i].mask);
                for (self.leaves(&self.priv.blocks[i])) |*l| {
                    if (self.genCurrent(l.va, l.gen)) {
                        _ = self.markChunks(l.host, l.mask);
                    } else self.bumpValBucket(l.host);
                }
            } else {
                for (self.leaves(&self.priv.blocks[i])) |*l| self.bumpValBucket(l.host);
'''),
    ('''    //   D.decode(cpu, b, pc, host)       fill b.{pc, host, end_pc, op, n,
''', '''    //   D.sameWords(cpu, b, va, page) bool  the same for b's words on one page
    //   D.leafAhead(cpu, b) bool         b would go on past its last branch
    //   D.decode(cpu, b, pc, host, warm) fill b.{pc, host, end_pc, op, n,
'''),
    ('''        const gen = self.execGen(pc);
        noteGlobalCodePage(host & ~page_mask);
''', '''        noteGlobalCodePage(host & ~page_mask);
'''),
    ('''            if (b.pc == pc and b.op != op_gone) {
                self.syncValEpoch();
''', '''            if (b.pc == pc and b.op != op_gone) {
                if (b.flags & block_again != 0 and b.tgen == no_tgen) {
                    b.flags &= ~block_again;
                    if (D.leafAhead(self, b)) break;
                }
                // Before this page: a leaf page's mark may take the place of this
                // page's, which retires its generation.
                const leaves_ok = for (self.leaves(b)) |*l| {
                    if (!self.trustLeaf(D, b, l)) break false;
                } else true;
                self.syncValEpoch();
'''),
    ('''                if (fast_ok or D.validate(self, b, host)) {
                    b.host = host;
                    b.tgen = gen;
''', '''                if (leaves_ok and (fast_ok or D.validate(self, b, host))) {
                    b.host = host;
                    b.tgen = self.execGen(pc);
'''),
    ('''        D.decode(self, b, pc, host);
        b.tgen = gen;
''', '''        const first = b.flags & block_again;
        D.decode(self, b, pc, host, b.pc == pc and b.host == host and first == 0);
        const again = b.flags & block_again;
'''),
    ('''        if (jc.enabled and heat != jc.never) b.jx.st = heat;
''', '''        if (jc.enabled and again != 0) b.jx.st = jc.countdown(self, b);
        if (jc.enabled and heat != jc.never and first == again) b.jx.st = heat;
        // Without a JIT nothing counts passes: it is looked up again after one.
        b.tgen = if (again != 0 and (!jc.enabled or b.jx.st == jc.never)) no_tgen else self.execGen(pc);
'''),
    ('const no_tgen = std.math.maxInt(u64);', 'pub const no_tgen = std.math.maxInt(u64);'),
])

# ---- the op ---------------------------------------------------------------------
edit('src/a64/ops.zig', [
    ('''    b_f,
    bl_f,
''', '''    b_f,
    bl_f,
    /// the same to a leaf on another page: a & 31 = 30 also sets x30 = imm + d..g
    /// (signed). The first one of a block checks its b leaf records (kwemu.Leaf),
    /// which start c slots after this op.
    b_far,
'''),
    ('''/// Op kinds. Field names: a, b, c (bytes 1..3, register slots unless
''', '''/// In `a` of a followed call (bl_f, b_far): the block also has its return.
pub const returned: u8 = 0x80;

/// Op kinds. Field names: a, b, c (bytes 1..3, register slots unless
'''),
    ('    return if (o.h == .b_f or o.h == .bl_f) o.imm else pc +% 4;',
     '    return if (o.h == .b_f or o.h == .bl_f or o.h == .b_far) o.imm else pc +% 4;'),
])
edit('src/a64/opexec.zig', [
    ('''    /// This side exit was taken; pc is set.
    side,
};''', '''    /// This side exit was taken; pc is set.
    side,
    /// This branch to a leaf ran as a plain one (pc is set): the leaf's page
    /// changed, and the block needs a lookup.
    stale,
};'''),
    ('''        .b => {
            x[ops.zr] = imm;
            return .done;
        },
''', '''        .b_far => {
            if (w & 0x1f00 != 0) x[30] = imm +% @as(u64, @bitCast(@as(i64, @bitCast(w)) >> 32));
            if (fld(w, 2) != 0 and !leavesCurrent(cpu, o)) {
                x[ops.zr] = imm;
                return .stale;
            }
            return .cont;
        },
        .b => {
            x[ops.zr] = imm;
            return .done;
        },
'''),
    ('''/// The first 8 bytes of an op in one load.
''', '''/// Whether every page of the block's leaves is as its record says (b_far `o`), or
/// is again.
noinline fn leavesCurrent(cpu: *Cpu, o: [*]const Op) bool {
    const l: [*]const kwemu.Leaf = @ptrCast(o + o[0].c);
    for (l[0..o[0].b]) |*r| if (!cpu.genCurrent(r.va, r.gen))
        return cpu.retrust(@import("tier.zig").Blocks, &cpu.priv.blocks[r.block]);
    return true;
}

/// The first 8 bytes of an op in one load.
'''),
])

# ---- the decoder ----------------------------------------------------------------
edit('src/a64/tier.zig', [
    ('''pub const max_block = 64;
const page_mask: u64 = 0xfff;
''', f'''pub const max_block = 64;
const page_mask: u64 = 0xfff;

/// Instructions of a leaf on another page that a block may take in. The tests
/// also run with 0: a branch to another page and a RET end the block.
pub const leaf_max = {insns};
pub var leaf_test: usize = leaf_max;
inline fn leafMax() usize {{
    return if (builtin.is_test) leaf_test else leaf_max;
}}

/// Whether `inst`, not a branch, could write X30. Rd is bits 4..0; a load or store
/// may also write its base, a second register or a status. Hints other than NOP and
/// BTI may sign or strip X30. A yes for an instruction that does not (V30, part of
/// an offset) only ends the block at its RET.
pub fn mayWriteLr(inst: u32) bool {{
    if (inst & 0xffff_f01f == 0xd503_201f) return inst != 0xd503_201f and inst & 0xffff_ff3f != 0xd503_241f;
    if (inst & 31 == 30) return true;
    if ((inst >> 25) & 5 != 4 or inst & 0x3b00_0000 == 0x3900_0000) return false; // no load or store, or [Xn, #imm]
    inline for (.{{ 5, 10, 16 }}) |s| if ((inst >> s) & 31 == 30) return true;
    return false;
}}

/// Whether the code at host address `start` is a leaf of at most `max` instructions:
/// it stays on its page until a RET, a BR or a B leaves it, and has no call, trap
/// or barrier and nothing that may write X30. Conditional branches fall through, as
/// in a block. Only worth and size: `decode` reads each word again, and what it
/// makes of any code is exact.
fn isLeaf(start: u64, max: usize) bool {{
    var at = start;
    for (0..max) |_| {{
        const w = Cpu.hostRead(u32, at);
        if (w & 0xffbf_fc1f == 0xd61f_0000) return true; // BR, RET
        if (w >> 26 == 0b000101) {{ // B
            at +%= @bitCast(@as(i64, @as(i28, @bitCast(@as(u28, @truncate(w << 2))))));
            if ((at ^ start) & ~page_mask != 0) return true;
            continue;
        }}
        const cond = w >> 24 == 0x54 or (w >> 25) & 0x3f == 0x1a or (w >> 25) & 0x3f == 0x1b;
        if (!cond) switch (w >> 24) {{
            0x94...0x97, 0xd4, 0xd6, 0xd7, 0 => return false, // BL, exceptions, BLR and PAC branches, UDF
            // system: MRS, NOP and BTI only
            0xd5 => if (w >> 20 != 0xd53 and w & 0xffff_f01f != 0xd503_201f) return false,
            else => {{}},
        }};
        if (!cond and mayWriteLr(w)) return false;
        at +%= 4;
        if (at & page_mask == 0) return false;
    }}
    return false;
}}

/// The leaf pages of the block that `decode` is working on.
const Leaves = struct {{
    cpu: *Cpu,
    b: *const Block,
    home: u64,
    rec: [kwemu.max_leaves]kwemu.Leaf = undefined,
    n: usize = 0,

    /// Pages of one exec-TLB set would push each other's generations out.
    fn sameSet(a: u64, b: u64) bool {{
        return kwemu.xset(a >> 12) == kwemu.xset(b >> 12);
    }}

    /// The record of the page of `t` if a leaf of at most `max` instructions is there.
    fn enter(l: *Leaves, t: u64, max: usize) ?*kwemu.Leaf {{
        const va = t & ~page_mask;
        const known: ?*kwemu.Leaf = for (l.rec[0..l.n]) |*r| {{
            if (r.va == va) break r;
            if (sameSet(r.va, va)) return null;
        }} else null;
        if (known == null and (l.n == kwemu.max_leaves or sameSet(l.home, va))) return null;
        if (t == va) return null; // `decode` ends a block at the start of a page
        const host = l.cpu.execHost(va) catch return null;
        if (!isLeaf(host + (t & page_mask), max)) return null;
        if (known) |r| return r;
        // As lookupSlow: the filter bit and the epoch before the first word is read.
        Cpu.noteGlobalCodePage(host);
        l.rec[l.n] = .{{ .gen = 0, .va = va, .host = host, .mask = 0, .val_epoch = l.cpu.currentValEpoch(host), .block = jc.blockIndex(l.cpu, l.b) }};
        l.n += 1;
        return &l.rec[l.n - 1];
    }}
}};
'''),
    ('''    /// Ops, a trailing goto, and the raw words (4 per slot).
    pub const max_slots = max_block + 1 + max_block / 4;
''', '''    /// Ops, a trailing goto, the raw words (4 per slot) and the leaf records.
    pub const max_slots = max_block + 1 + max_block / 4 + kwemu.max_leaves * kwemu.leaf_slots;
'''),
    ('''        const page = host & ~page_mask;
        const o = arena[at..][0..b.ninsn];
        var pc = b.pc;
        for (o, 0..) |op, k| {
            if (Cpu.hostRead(u32, page + (pc & page_mask)) != raw[k]) return false;
            pc = ops.nextPc(op, pc);
        }
        return true;
    }

    pub fn decode(cpu: *Cpu, b: *Block, pc: u64, host: u64) void {
''', '''        return sameWords(cpu, b, b.pc & ~page_mask, host & ~page_mask);
    }

    /// Whether the instructions of `b` on guest page `va` are those in host page `page`.
    pub fn sameWords(cpu: *Cpu, b: *const Block, va: u64, page: u64) bool {
        const arena = cpu.opArena(Op);
        const at = cpu.opIndex(b.op);
        const raw: [*]const u32 = @ptrCast(arena + at + b.n);
        var pc = b.pc;
        for (arena[at..][0..b.ninsn], 0..) |op, k| {
            if (pc & ~page_mask == va and Cpu.hostRead(u32, page + (pc & page_mask)) != raw[k]) return false;
            pc = ops.nextPc(op, pc);
        }
        return true;
    }

    /// Whether `b`, which ended at a branch to another page, would go on there now.
    pub fn leafAhead(cpu: *Cpu, b: *const Block) bool {
        var l: Leaves = .{ .cpu = cpu, .b = b, .home = b.pc & ~page_mask };
        return l.enter(cpu.opArena(Op)[cpu.opIndex(b.op) + b.n - 1].imm, leafMax()) != null;
    }

    /// `warm`: this block made its first passes. Only then does it take in leaves from
    /// other pages: code that runs a few times costs no scan and no second decode, and a
    /// page that the first pass called is mapped by now.
    /// shortcut: a leaf page still unmapped at the second look ends the block until
    /// the arena is reset, retry on the later lookups if that shows up in profiles.
    pub fn decode(cpu: *Cpu, b: *Block, pc: u64, host: u64, warm: bool) void {
'''),
    ('''        const page = host & ~page_mask;
        const vpage = pc & ~page_mask;
        var n: usize = 0;
''', '''        // The page `cur` is on, the block's own or a leaf's, and its chunk mask.
        const home = pc & ~page_mask;
        var page = host & ~page_mask;
        var vpage = home;
        var leaves: Leaves = .{ .cpu = cpu, .b = b, .home = home };
        var first_far: usize = 0;
        var leaf_at: usize = 0;
        var again = false;
        // X30 while a BL of this block (op `call`) was the last to write it, else 0.
        var lr: u64 = 0;
        var call: usize = 0;
        var n: usize = 0;
'''),
    ('''        var mask: u64 = 0;
        while (n < max_block) {
''', '''        var mask: u64 = 0;
        var chunks = &mask;
        while (n < max_block) {
'''),
    ('''            mask |= @as(u64, 1) << @intCast((cur & page_mask) >> 6);
            const next = cur +% 4;
            cur = next;
''', '''            chunks.* |= @as(u64, 1) << @intCast((cur & page_mask) >> 6);
            const next = cur +% 4;
            cur = next;
            if (d.h() == .br) {
                // A return to this block's own call, or a branch island: the target is known.
                const r = d.op().b;
                const t = if (r == 30) lr else if (n >= 2) constant(o[n - 2], o[n - 1], r) else 0;
                if (t != 0 and t & 3 == 0 and leafMax() != 0) {
                    d = .{ .lo = @intFromEnum(ops.H.b), .imm = t, .ends = true };
                    if (r == 30) o[call].a |= ops.returned;
                }
            } else if (lr != 0 and !d.ends and mayWriteLr(inst)) lr = 0;
'''),
    ('''                    const t = d.imm;
                    if (t & ~page_mask == vpage and t != pc) {
                        if (d.h() == .bl) {
''', '''                    const t = d.imm;
                    const to = t & ~page_mask;
                    if (to != vpage and to != home) {
                        if (vpage == home) leaf_at = n + 1;
                        if (!warm) again = leafMax() != 0 else if (leaves.enter(t, leafMax() -| (n + 1 - leaf_at))) |l| {
                            if (leaves.n == 1 and l.mask == 0) first_far = n;
                            if (d.h() == .bl) {
                                lr = next;
                                call = n;
                                d.lo = @as(u64, @intFromEnum(ops.H.b_far)) | 30 << 8 | (next -% t) << 32;
                            } else d.lo = @intFromEnum(ops.H.b_far);
                            page = l.host;
                            vpage = to;
                            chunks = &l.mask;
                            cur = t;
                            linear = false;
                            end = false;
                        }
                    } else if (t != pc and (to == vpage or d.h() == .b)) {
                        if (to != vpage) {
                            page = host & ~page_mask;
                            vpage = home;
                            chunks = &mask;
                        }
                        if (d.h() == .bl) {
                            lr = next;
                            call = n;
'''),
    ('''        cpu.priv.ops_used += n + (ninsn + 3) / 4;
''', '''        const at = n + (ninsn + 3) / 4;
        if (leaves.n != 0) {
            const rec: [*]kwemu.Leaf = @ptrCast(arena + start + at);
            for (leaves.rec[0..leaves.n], rec) |*l, *r| {
                cpu.markCode(l.host, l.mask);
                l.gen = cpu.execGenOf(l.va);
                r.* = l.*;
            }
            o[first_far].b = @intCast(leaves.n);
            o[first_far].c = @intCast(at - first_far);
        }
        cpu.priv.ops_used += at + leaves.n * kwemu.leaf_slots;
'''),
    ('''            .flags = if (linear and (pc & page_mask) + (@as(u64, ninsn) << 2) <= 4096) 1 else 0,
        };
    }
''', '''            .flags = @as(u8, if (linear and (pc & page_mask) + (@as(u64, ninsn) << 2) <= 4096) 1 else 0) |
                @as(u8, @intCast(leaves.n)) << 1 | if (again) kwemu.block_again else 0,
        };
    }

    /// What ADRP xR and ADD xR, xR (`p` and `q`) leave in xR; 0 for other ops.
    fn constant(p: Op, q: Op, r: u8) u64 {
        return if (p.h == .movi and p.a == r and q.h == .add_i and q.a == r and q.b == r and q.d == 0) p.imm +% q.imm else 0;
    }
'''),
    ('''            .stop => {
                left -= 1;
                regs.pc = pcAt(cpu, blk, k + 1);
            },
''', '''            .stop => {
                left -= 1;
                regs.pc = pcAt(cpu, blk, k + 1);
            },
            .stale => {
                left -= 1;
                cpu.distrust(blk);
            },
'''),
    # -Dkwemu-stats
    ('''    const th = cpu.priv.jit.threshold;
    const after: u64 = th -| s;
''', '''    const after: u64 = jc.heatOf(cpu, b);
'''),
    ('Ax.lost_drop, cpu.priv.jit.threshold -| s);', 'Ax.lost_drop, jc.heatOf(cpu, b));'),
    ('Ar.heat_kept, cpu.priv.jit.threshold -| b.jx.st);', 'Ar.heat_kept, jc.heatOf(cpu, b));'),
])

# ---- the JIT --------------------------------------------------------------------
edit('src/emu/jitcore.zig', [
    ('''/// Block-table replacement (kwemu lookupSlow): of a set's two ways, the one
''', '''/// The instructions that b counts down from: the compile threshold, but first those of
/// `first_passes` passes if it ends at a branch to another page (kwemu.block_again).
pub fn countdown(cpu: *Cpu, b: *const Block) u32 {
    const th = cpu.priv.jit.threshold;
    return if (b.flags & kwemu.block_again != 0) @min(th, first_passes * @as(u32, b.ninsn)) else th;
}
pub const first_passes = 8;

/// Whether b counted down its first passes only. Then `run` looks it up again.
fn firstPasses(cpu: *Cpu, b: *Block) bool {
    if (b.flags & kwemu.block_again == 0) return false;
    b.jx.st = @max(1, cpu.priv.jit.threshold -| countdown(cpu, b));
    b.tgen = kwemu.no_tgen;
    return true;
}

/// Block-table replacement (kwemu lookupSlow): of a set's two ways, the one
'''),
    ('        const loss = (cpu.priv.jit.threshold -| s) >> 4;\n', '        const loss = @max(h0, h1) >> 4;\n'),
    ('fn heatOf(cpu: *Cpu, b: *const Block) u32 {', 'pub fn heatOf(cpu: *Cpu, b: *const Block) u32 {'),
    ('''    if (s == never) return 0;
    return cpu.priv.jit.threshold -| s;
''', '''    if (s == never) return 0;
    return countdown(cpu, b) -| s;
'''),
    ('''        noinline fn compile(cpu: *Cpu, b: *Block) bool {
            @branchHint(.cold);
''', '''        noinline fn compile(cpu: *Cpu, b: *Block) bool {
            @branchHint(.cold);
            if (firstPasses(cpu, b)) return true;
'''),
    ('''            if (st.caps & cap_available == 0) return false;
            if (cpu.tenuredWorn()) {
''', '''            if (st.caps & cap_available == 0) return false;
            if (firstPasses(cpu, b)) {
                st.page_heat[@intCast((b.pc >> 12) & 4095)] = st.page_heat_thresh; // its next pass is back here
                return true;
            }
            if (cpu.tenuredWorn()) {
'''),
    ('                if (c.jx.st == never or c.jx.st >= compiled or !I.supported(I.ops(cpu, c)[0]) or selfLoop(cpu, c)) return null;\n',
     '                if (c.jx.st == never or c.jx.st >= compiled or c.flags & kwemu.block_again != 0 or !I.supported(I.ops(cpu, c)[0]) or selfLoop(cpu, c)) return null;\n'),
    ('            return b.pc != std.math.maxInt(u64) and b.op != kwemu.op_gone and I.supported',
     '            return b.pc != std.math.maxInt(u64) and b.op != kwemu.op_gone and b.flags & kwemu.block_again == 0 and I.supported'),
    ('\nfn blockIndex(cpu: *Cpu, ', '\npub fn blockIndex(cpu: *Cpu, '),
    ('''            /// exec-TLB set (`tlb_x`, 2 ways of XTlb, set (pc >> 12) &
            /// (sets - 1)); l_e''', '''            /// exec-TLB set (`tlb_x`, 2 ways of XTlb, set `kwemu.xset(pc >>
            /// 12)`); l_e'''),
    ('''                e.k64(12);
                e.op(W.i64_shr_u);
                e.k64(xtlb_sets - 1);
''', '''                e.k64(12);
                e.op(W.i64_shr_u);
                e.get(I.l_npc);
                e.k64(27);
                e.op(W.i64_shr_u);
                e.op(W.i64_xor);
                e.k64(xtlb_sets - 1);
'''),
    ('tlb_x_off + 2 * ((b.pc >> 12) % xtlb_sets) * @sizeOf(XTlb)', 'tlb_x_off + 2 * kwemu.xset(b.pc >> 12) * @sizeOf(XTlb)'),
])
edit('src/a64/jit/emit.zig', [
    ('''/// Arena slots of a block: its ops, then its raw words (tier.Blocks).
''', '''/// Arena slots of a block: its ops, then its raw words and leaf records (tier.Blocks).
'''),
    ('    return b.n + (@as(u32, b.ninsn) + 3) / 4;\n',
     '    return b.n + (@as(u32, b.ninsn) + 3) / 4 + @as(u32, (b.flags >> 1) & 7) * kwemu.leaf_slots;\n'),
])
edit('src/a64/jit/alu.zig', [
    ('        .branch => if (o.h == .b_f or o.h == .bl_f) .none else .use,',
     '        .branch => if (o.h == .b_f or o.h == .bl_f or (o.h == .b_far and o.b == 0)) .none else .use,'),
])
edit('src/a64/jit/branch.zig', [
    ('''    .bcond_x, .cbz_x, .tbz_x, .b_f, .bl_f, .bcond, .cbz, .tbz, .b, .bl, .br, .blr, .goto,
};''', '''    .bcond_x, .cbz_x, .tbz_x, .b_f, .bl_f, .b_far, .bcond, .cbz, .tbz, .b, .bl, .br, .blr, .goto,
};'''),
    ('                .bl_f => if (link(mo) == target_pc) return true,',
     '                .bl_f, .b_far => if (calls(mo) and link(mo) == target_pc) return true,'),
    ('        .bcond_x, .cbz_x, .tbz_x, .b_f, .bl_f, .bcond, .cbz, .tbz, .b, .bl, .br, .blr, .goto => true,',
     '        .bcond_x, .cbz_x, .tbz_x, .b_f, .bl_f, .b_far, .bcond, .cbz, .tbz, .b, .bl, .br, .blr, .goto => true,'),
    ('''        .bl_f, .bl => cm.wr(30),
''', '''        .bl_f, .bl => cm.wr(30),
        .b_far => if (calls(o)) cm.wr(30) else .{},
'''),
    ('''/// x30 of a followed BL: (imm & ~0xfff) + d:e (tier.zig, decode).
fn link(o: Op) u64 {
''', '''/// Whether followed branch o (bl_f, b_far) is a call.
fn calls(o: Op) bool {
    return o.h == .bl_f or o.a & 31 != 0;
}

/// x30 of a followed BL: (imm & ~0xfff) + d:e (tier.zig, decode); imm + d..g on
/// another page.
fn link(o: Op) u64 {
    if (o.h == .b_far) return o.imm +% @as(u64, @bitCast(@as(i64, @as(i32, @bitCast(o.aux())))));
'''),
    ('''        .b_f => {},
        .bl_f => {
''', '''        .b_f => {},
        .b_far => {
            if (o.b != 0) checkLeaves(e, o, at);
            if (calls(o)) {
                e.k64(link(o));
                cm.set(e, 30);
            }
        },
        .bl_f => {
'''),
    ('''pub fn beginMember(e: *Emit, o: []const Op) void {
''', '''/// A block's first b_far: hand it back unless every page of the block's leaves has the
/// generation that its record holds. Like a member's tgen in `checkedEntry`: nothing
/// in compiled code changes the exec TLB, so this holds for the rest of the pass,
/// and the records are found through the pool entry's op number, so the module
/// has no address, generation or slot in it.
fn checkLeaves(e: *Emit, o: Op, at: At) void {
    const m = if (e.rg) |rg| for (0..rg.n) |i| {
        if (rg.block(i) == at.b) break i;
    } else unreachable else 0;
    const P = @FieldType(kwemu.Cpu, "priv");
    const priv = @offsetOf(kwemu.Cpu, "priv");
    const st = priv + @offsetOf(P, "jit");
    // l_e = cpu + the arena offset of the block's ops (Cpu.opIndex)
    e.get(jc.l_cpu);
    e.get(jc.l_cpu);
    e.addr();
    e.mem(W.i64_load32_u, 2, st + @offsetOf(jc.State, "cur_slot"));
    e.k64(@sizeOf(@typeInfo(@FieldType(jc.State, "member_op")).array.child));
    e.op(W.i64_mul);
    e.op(W.i64_add);
    e.addr();
    e.mem(W.i64_load32_u, 2, st + @offsetOf(jc.State, "member_op") + m * 4);
    e.get(jc.l_cpu);
    e.addr();
    e.mem(W.i64_load, 3, priv + @offsetOf(P, "nursery"));
    e.tee(cm.l_t);
    e.op(W.i64_sub);
    e.get(jc.l_cpu);
    e.addr();
    e.mem(W.i64_load, 3, priv + @offsetOf(P, "ten_mask"));
    e.op(W.i64_and);
    e.get(cm.l_t);
    e.op(W.i64_add);
    e.k64(@sizeOf(Op));
    e.op(W.i64_mul);
    e.get(jc.l_cpu);
    e.op(W.i64_add);
    e.set(cm.l_e);
    // The records are in the order in which the block's far branches reach the pages.
    var pages: [kwemu.max_leaves]u64 = undefined;
    var n: usize = 0;
    for (jit.ops(e.cpu(), at.b)[at.k..]) |x| {
        if (x.h != .b_far) continue;
        const page = x.imm >> 12;
        if (std.mem.indexOfScalar(u64, pages[0..n], page) != null) continue;
        const rec = priv + @offsetOf(P, "ops") + (at.k + o.c + n * kwemu.leaf_slots) * @sizeOf(Op);
        const gen0 = priv + @offsetOf(P, "tlb_x") + 2 * kwemu.xset(page) * @sizeOf(kwemu.XTlb) + @offsetOf(kwemu.XTlb, "gen");
        e.get(cm.l_e);
        e.addr();
        e.mem(W.i64_load, 3, rec + @offsetOf(kwemu.Leaf, "gen"));
        e.tee(cm.l_t);
        e.get(jc.l_cpu);
        e.addr();
        e.mem(W.i64_load, 3, gen0);
        e.op(W.i64_ne);
        e.get(cm.l_t);
        e.get(jc.l_cpu);
        e.addr();
        e.mem(W.i64_load, 3, gen0 + @sizeOf(kwemu.XTlb));
        e.op(W.i64_ne);
        e.op(W.i32_and);
        if (n != 0) e.op(W.i32_or);
        pages[n] = page;
        n += 1;
    }
    std.debug.assert(n == o.b);
    e.open(W.@"if", W.void_t);
    e.handBack(at.k, at.pc);
    e.close();
}

pub fn beginMember(e: *Emit, o: []const Op) void {
'''),
    ('''        .bl_f => .{ link(o), null },
''', '''        .bl_f, .b_far => .{ if (calls(o) and o.a & ops.returned == 0) link(o) else null, null },
'''),
])

# ---- KW_V27_OBJC_FUSE --------------------------------------------------------------
if fuse:
    (tree / 'src/a64/objc.zig').write_text('''// SPDX-License-Identifier: GPL-2.0-only
//! KW_V27_OBJC_FUSE: the interpreter runs the fast paths of iOS 26's objc_msgSend (a
//! hit in the method cache), objc_retain_xN and objc_release_xN in one step each.
//! `Blocks.decode` marks a far branch when all their words follow it in the block.
//! The words stay in the block as ops: where a fast path does not apply it has had
//! no effect, and the ops run. The JIT compiles the ops and does not see the marks.

const builtin = @import("builtin");
const c = @import("common.zig");
const lse = @import("lse.zig");
const ops = @import("ops.zig");
const kwemu = @import("../emu/kwemu.zig");
const Cpu = kwemu.Cpu;

/// Bits 5 and 6 of `a` of a b_far: what it branches to.
pub const Fast = enum(u2) { none, send, retain, release };
/// The tests count the fast paths taken.
pub var taken: [4]u64 = @splat(0);

/// objc_msgSend up to its BR, then the rest of the loop over the buckets. The same
/// in all 36 copies of the shared cache.
pub const send_words = [_]u32{
    0xf100001f, 0x5400068d, 0xf940000e, 0x927dcdd0, 0xaa0003ea, 0xf2ed5c2a, 0xd503201f, 0xaa1003ef,
    0xf9400a0b, 0x3700030b, 0x9240bd6a, 0xd370fd6b, 0xca411c2c, 0x0a0b018c, 0x8b0c114d, 0xa8ff25b1,
    0xeb01013f, 0x54000081, 0xca01014a, 0xca10014a, 0xd61f0220, 0xb4002269, 0xeb0a01bf, 0x54ffff02,
};
const send_len = 21;
/// objc_retain_x20 and objc_release_x20.
pub const retain_words = [_]u32{
    0xea140280, 0x54ffdbad, 0xf9400290, 0x927d9e11, 0xf9401231, 0x3617d9f1, 0x3607dad0, 0xd377fe11, 0xb4ffdad1,
    0xd2e02011, 0xab110211, 0x54ffda42, 0xaa1003e1, 0xc8b07e91, 0xeb10003f, 0x54fffe81, 0xd65f03c0,
};
pub const release_words = [_]u32{
    0xea140280, 0x54ffb2ed, 0xf9400290, 0x927d9e02, 0xf9401051, 0x36100331, 0x360003b0, 0xd377fe11, 0xb4ffb211, 0xf100063f,
    0x54000260, 0xd2e02011, 0xcb110211, 0xaa1003e1, 0xc8b0fe91, 0xeb10003f, 0x54fffe61, 0xd377fe31, 0xb4000051, 0xd65f03c0,
};

/// Whether `raw` starts with `words` for some xN instead of x20, whose slow paths may
/// be anywhere. Not if xN is one of the registers written before the CAS (index `cas`).
fn starts(raw: []const u32, comptime words: []const u32, comptime cas: usize) bool {
    if (raw.len < words.len) return false;
    const n = raw[0] >> 5 & 31;
    if (n == 1 or n == 16 or n == 17 or n == 31 or (n == 2 and words.len == release_words.len)) return false;
    const other = n ^ 20;
    for (raw[0..words.len], words, 0..) |w, want, k| {
        const offset: u32 = if (want >> 24 == 0x54 or want >> 25 & 0x3f == 0x1a) 0x7ffff << 5 // B.cond, CBZ
            else if (want >> 25 & 0x3f == 0x1b) 0x3fff << 5 else 0; // TBZ
        const xn = if (k == 0) other << 5 | other << 16 else if (k == 2 or k == cas) other << 5 else 0;
        if ((w ^ want ^ xn) & ~offset != 0) return false;
    }
    return true;
}

/// Whether the loop of the objc_msgSend at `va` goes on in host page `page` after its BR.
pub fn loops(va: u64, page: u64) bool {
    const at = va & 0xfff;
    if (at + 4 * send_words.len > 4096) return false;
    for (send_words[send_len..], send_len..) |w, k| if (Cpu.hostRead(u32, page + at + 4 * k) != w) return false;
    return true;
}

/// What `raw`, the words of a block after its far branch to `va` on leaf page `l`, are.
pub fn recognize(raw: []const u32, va: u64, l: *kwemu.Leaf) Fast {
    if (starts(raw, &retain_words, 13)) return .retain;
    if (starts(raw, &release_words, 14)) return .release;
    if (raw.len < send_len or !loops(va, l.host)) return .none;
    for (raw[0..send_len], send_words[0..send_len]) |w, want| if (w != want) return .none;
    l.mask |= kwemu.chunkMask((va & 0xfff) + 4 * send_len, 4 * (send_words.len - send_len));
    return .send;
}

/// Run what follows `o`, a marked b_far, up to its BR or RET. `room`: instructions that
/// may retire beyond the block's own. Returns the ops done (0: none, nothing has
/// changed) | the further instructions they stand for << 8.
pub noinline fn run(cpu: *Cpu, x: [*]u64, o: [*]const ops.Op, room: u64) u64 {
    const fast: Fast = @enumFromInt(o[0].a >> 5 & 3);
    const done = switch (fast) {
        .none => unreachable,
        .send => send(cpu, x, room),
        .retain => retain(cpu, x, o[1].b),
        .release => release(cpu, x, o[1].b),
    };
    if (done == 0) return 0;
    @as(*u32, @ptrCast(x + ops.nzcv_slot)).* = 0b0110 << 28; // the last CMP was equal
    if (builtin.is_test) taken[@intFromEnum(fast)] += 1;
    return done;
}

fn read(cpu: *Cpu, va: u64) ?u64 {
    return Cpu.hostRead(u64, cpu.readFast(va, 8) orelse return null);
}

fn send(cpu: *Cpu, x: [*]u64, room: u64) u64 {
    if (@as(i64, @bitCast(x[0])) <= 0) return 0; // nil or tagged
    const isa = read(cpu, x[0]) orelse return 0;
    const class = isa & 0x7f_ffff_ffff_fff8;
    const cache = read(cpu, class + 0x10) orelse return 0;
    if (cache & 1 != 0) return 0; // built into the shared cache: another layout
    const buckets = cache & 0xffff_ffff_ffff;
    const sel = x[1];
    const first = (sel ^ sel >> 7) & cache >> 48;
    var at = buckets + (first << 4);
    var more: u64 = 0;
    while (true) : (more += 6) {
        const bucket = cpu.readFast(at, 16) orelse return 0;
        const key = Cpu.hostRead(u64, bucket + 8);
        at -%= 16;
        if (key == sel) {
            x[17] = Cpu.hostRead(u64, bucket);
            break;
        }
        if (key == 0 or at < buckets or more + 6 > room) return 0; // a miss, or on from the last bucket
    }
    x[9] = sel;
    x[10] = buckets ^ sel ^ class;
    x[11] = cache >> 48;
    x[12] = first;
    x[13] = at;
    x[14] = isa;
    x[15] = class;
    x[16] = class;
    return send_len - 1 | more << 8;
}

const Object = struct {
    isa: u64,
    at: *u64,

    /// Object `obj` if its count is in its isa, with the default retain and release.
    fn of(cpu: *Cpu, obj: u64) ?Object {
        if (@as(i64, @bitCast(obj)) <= 0 or obj & 7 != 0) return null;
        const at: *u64 = @ptrFromInt(@as(usize, @intCast(cpu.writeFast(obj, 8) orelse return null)));
        const isa = at.*;
        const flags = read(cpu, classOf(isa) + 0x20) orelse return null;
        return if (flags & 4 != 0 and isa & 1 != 0 and isa >> 55 != 0) .{ .isa = isa, .at = at } else null;
    }
    fn classOf(isa: u64) u64 {
        return isa & 0x7ff_ffff_fff8;
    }
    /// The CAS. False, with nothing written, if another CPU was faster.
    fn set(o: Object, new: u64) bool {
        if (c.smp) return lse.casShared(u64, o.at, o.isa, new) == o.isa;
        o.at.* = new;
        return true;
    }
};
const one = 1 << 56; // in the isa: one reference; bit 55: more of them in a side table

fn retain(cpu: *Cpu, x: [*]u64, n: u8) u64 {
    const obj = x[n];
    const o = Object.of(cpu, obj) orelse return 0;
    const new = o.isa +% one;
    if (new < one or !o.set(new)) return 0;
    x[0] = obj;
    x[1] = o.isa;
    x[16] = o.isa;
    x[17] = new;
    return retain_words.len - 1;
}

fn release(cpu: *Cpu, x: [*]u64, n: u8) u64 {
    const obj = x[n];
    const o = Object.of(cpu, obj) orelse return 0;
    if (o.isa >> 55 <= 2) return 0; // none left in the isa then: borrow from the side table, or dealloc
    const new = o.isa - one;
    if (!o.set(new)) return 0;
    x[0] = obj;
    x[1] = o.isa;
    x[2] = Object.classOf(o.isa);
    x[16] = o.isa;
    x[17] = new >> 55;
    return release_words.len - 1;
}
''')
    edit('src/emu/kwemu.zig', [
        ('inline fn chunkMask(off: u64, len: u64) u64 {', 'pub inline fn chunkMask(off: u64, len: u64) u64 {'),
    ])
    edit('src/a64/opexec.zig', [
        ('const tier = @import("tier.zig");\n', 'const tier = @import("tier.zig");\nconst objc = @import("objc.zig");\n'),
        ('''                break :blk doOp(h, w, o, x, cpu, end_pc);
''', '''                const r = doOp(h, w, o, x, cpu, end_pc);
                if (h == .b_far and w & 0x6000 != 0 and r == .cont) {
                    // Every CPU stops within 64 instructions (tier.zig, code coherence).
                    const done = objc.run(cpu, x, o, @min(left, tier.max_block - n));
                    o += done & 0xff;
                    left -= done >> 8;
                }
                break :blk r;
'''),
    ])
    edit('src/a64/tier.zig', [
        ('const opexec = @import("opexec.zig");\n', 'const opexec = @import("opexec.zig");\npub const objc = @import("objc.zig");\n'),
        ('''            pc = ops.nextPc(op, pc);
        }
        return true;
''', '''            pc = ops.nextPc(op, pc);
            if (op.h == .b_far and op.a >> 5 & 3 == @intFromEnum(objc.Fast.send) and pc & ~page_mask == va and !objc.loops(pc, page)) return false;
        }
        return true;
'''),
        ('''        const at = n + (ninsn + 3) / 4;
        if (leaves.n != 0) {
''', '''        const at = n + (ninsn + 3) / 4;
        if (leaves.n != 0) {
            for (o[first_far..ninsn], first_far..) |*op, k| if (op.h == .b_far) for (leaves.rec[0..leaves.n]) |*l| {
                if (l.va == op.imm & ~page_mask) op.a |= @as(u8, @intFromEnum(objc.recognize(raw[k + 1 .. ninsn], op.imm, l))) << 5;
            };
'''),
    ])

# ---- tests ----------------------------------------------------------------------
# The block fuzz of the tier takes other programs, and steps of a second CPU. Its
# assembler becomes public.
fuzz = tree / 'src/a64/tier_tests.zig'
assembler, = re.findall(r'(?s)const A = struct \{\n.*?\n\};\n', fuzz.read_text())
edit('src/a64/tier_tests.zig', [
    (assembler, re.sub(r'(?m)^(    |)(const|fn) ', r'\1pub \2 ', assembler)),
    ('const code_pages = 2;', '''pub var code_pages: u32 = 2;
/// Changes the random program before it runs.
pub var overlay: ?*const fn (std.Random, []u32) void = null;
/// Runs after every event, on the tier's machine and the reference's.
pub var kernel: ?*const fn (std.Random, *[2]Machine) anyerror!void = null;'''),
    ('fn gen(r: std.Random, out: []u32, i: usize) usize {', 'pub fn gen(r: std.Random, out: []u32, i: usize) usize {'),
    ('''    var prog: [code_pages * 1024]u32 = undefined;
    var i: usize = 0;
    while (i < prog.len) i += gen(r, &prog, i);
''', '''    var buf: [4 * 1024]u32 = undefined;
    const prog = buf[0 .. code_pages * 1024];
    var i: usize = 0;
    while (i < prog.len) i += gen(r, prog, i);
    if (overlay) |change| change(r, prog);
'''),
    ('fn fuzzOne(gpa: std.mem.Allocator, seed: u64, max_insns: u64) !void {',
     'pub fn fuzzOne(gpa: std.mem.Allocator, seed: u64, max_insns: u64) !void {'),
    ('''            5 => if (T.paOf(lazy_va) != 0) for (&f.m) |*m| m.unmap(lazy_va),
            else => {},
        }
''', '''            5 => if (T.paOf(lazy_va) != 0) for (&f.m) |*m| m.unmap(lazy_va),
            else => {},
        }
        if (kernel) |step| try step(r, &f.m);
'''),
])
# Its second block is a leaf of the first now.
edit('src/a64/jit/bits.zig', [
    ('''test "a64 jit bits: high multiply with and without wide Wasm instructions" {
    if (!jc.enabled) return error.SkipZigTest;
''', '''test "a64 jit bits: high multiply with and without wide Wasm instructions" {
    if (!jc.enabled) return error.SkipZigTest;
    const tier = @import("../tier.zig");
    tier.leaf_test = 0;
    defer tier.leaf_test = tier.leaf_max;
'''),
])
edit('src/a64/jit/tests.zig', [
    ('    try t.expectEqual(@as(u32, 1000 - 5 * (chain_adds + 1)), blk.jx.st);\n',
     '    try t.expectEqual(jc.countdown(m.cpu, blk) - 5 * (chain_adds + 1), blk.jx.st);\n'),
])
name = 'kw-v27-leaf-test.zig'
(tree / 'src/a64/jit' / name).write_bytes((here / name).read_bytes())
with (tree / 'src/a64/jit/tests.zig').open('a') as f:
    f.write(f'''
comptime {{
    _ = @import("{name}");
}}
''')

print(f'Applied kw-v27-leaf (leaf_inline={inline}, max_insns={insns}, objc_fuse={fuse}) to {tree}')
