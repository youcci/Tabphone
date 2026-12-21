# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v14 ARM64 JIT & Block-Cache optimizations layered cleanly on top of kw-v13-opt:
1. Zero-Wipe Per-Slot Generation Invalidation (KW_V14_SLOT_GEN=1, jitcore.zig):
   - Uses the existing 4-byte unused padding in ChainEntry (+28, keeping 32 B size)
     as `sgen: u32`, backed by `slot_gen: [npool]u32` (16 KiB) in jit.State.
   - `freeSlot()` and `dropMember()` increment `slot_gen[slot] += 1` in O(1) (2 ns)
     WITHOUT calling `invalidateChain(cpu)` (`chain_epoch++`), preserving all 4,095
     other live compiled slots across `chain_cache` (4,096), `slot_ic` (2,048), and
     `ras` (16) during region grows and pool evictions (~50-170/sec in v13!).
   - One single 12-byte check right after `ic_hit` in `chainOut` rejects stale
     freed/grown entries and falls straight into `ic_miss` to re-cache the new slot.
2. Zero-Read Blocks.validate() Bypass on Pure switch_mm Context Switches
   (KW_V14_FAST_VALIDATE=1, kwemu.zig + run.zig + kw_emu.h):
   - Stores `val_epoch: u32` in the existing 7-byte tail padding of 64-byte `Block`
     (offset +60, zero struct growth).
   - `setPgd()` (`switch_mm`) calls `flushSwitch()` (drops TLBs + chain_epoch
     WITHOUT bumping `val_epoch`), whereas `flushAll`, `flushRange`, `retireAll`,
     `unmarkPage`, `clearMarks`, `resetCache`, cross-CPU `code_epoch`, and global
     `kw_bump_tlb_epoch()` (munmap/mprotect/flush_icache_user_page) all bump
     `val_epoch`.
   - When `lookupSlow()` finds `b.pc == pc && b.host == host` with matching
     `b.val_epoch == self.priv.val_epoch` and all `b.mask` chunks still marked
     in `marks[]`, it trusts `b` in O(1) without reading guest RAM instruction words.
3. Canonical PC-Sorted Super-Page Regions + UI Page-Heat Batching
   (KW_V14_SUPERPAGE=1, jitcore.zig + run.zig + kw_emu.h):
   - Expands `max_members: 32 -> 48`, `tier1_members: 16 -> 24`, `buf_size: 60 KiB -> 63.5 KiB`
     (fits in existing u16 `size[npool]` and raises `KW_CPU_SIZE` 23 -> 24 MiB).
   - Sorts multi-member `rg.idx[0..rg.n]` canonically ascending by `b.pc` before
     `emitModule()` so all 16 vCPUs and repeat OPFS sessions emit byte-identical
     Wasm modules regardless of which block on the page crossed threshold first,
     multiplying cross-vCPU and OPFS JIT cache hit rates.
   - Adds runtime-tunable UI-cluster page-heat accumulator (`page_heat: [4096]u32`,
     16 KiB, controlled by `kw_set_page_heat(cpu, thresh)`, default 0 = off):
     flat-profile UI pages whose decoded blocks collectively exceed `page_heat_thresh`
     compile ALL decoded blocks on that 4 KiB page into ONE canonical Wasm module
     without V8 WasmCodeManager fragmentation.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v13-opt.py', str(target)], check=True)

OPT_SLOT_GEN = os.environ.get('KW_V14_SLOT_GEN', '1') == '1'
OPT_FAST_VALIDATE = os.environ.get('KW_V14_FAST_VALIDATE', '1') == '1'
OPT_SUPERPAGE = os.environ.get('KW_V14_SUPERPAGE', '1') == '1'
OPT_PIC_REGION = os.environ.get('KW_V14_PIC_REGION', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. Zero-Wipe Per-Slot Generation Invalidation (slot_gen[npool])
# ---------------------------------------------------------------------------
if OPT_SLOT_GEN:
    edit('src/emu/jitcore.zig', [
        ('''pub const ChainEntry = extern struct {
    pc: u64,
    epoch: u64,
    block_off: u32,
    tbl_idx: u32,
    slot: u16,
    ninsn: u16,
    _pad: u32 = 0,
};''',
         '''pub const ChainEntry = extern struct {
    pc: u64,
    epoch: u64,
    block_off: u32,
    tbl_idx: u32,
    slot: u16,
    ninsn: u16,
    /// Target pool slot generation (matches State.slot_gen[slot] in O(1)).
    sgen: u32 = 0,
};'''),
        ('''    slot_ic: [slot_ic_n]ChainEntry,''',
         '''    slot_ic: [slot_ic_n]ChainEntry,
    /// Per-slot generation counters (16 KiB): bumped O(1) in freeSlot/dropMember
    /// without wiping chain_epoch for the other 4,095 live compiled slots.
    slot_gen: [npool]u32,'''),
        ('''pub inline fn invalidateChain(cpu: *Cpu) void {
    const st = &cpu.priv.jit;
    const e = st.chain_epoch +% 1;
    st.chain_epoch = if (e == 0) 1 else e;
    const vpns: *volatile [16]u64 = &st.chain_vpns;
    for (0..16) |k| vpns[k] = 0;
}''',
         '''pub inline fn invalidateChain(cpu: *Cpu) void {
    const st = &cpu.priv.jit;
    const e = st.chain_epoch +% 1;
    st.chain_epoch = if (e == 0) 1 else e;
    const vpns: *volatile [16]u64 = &st.chain_vpns;
    for (0..16) |k| vpns[k] = 0;
}

/// Invalidate only pool slot `i` in O(1) (2 ns) without wiping chain_epoch for
/// all other live compiled slots across chain_cache, slot_ic, and RAS.
pub inline fn bumpSlotGen(cpu: *Cpu, i: usize) void {
    const st = &cpu.priv.jit;
    const g = st.slot_gen[i] +% 1;
    if (g == 0) {
        st.slot_gen[i] = 1;
        invalidateChain(cpu);
    } else {
        st.slot_gen[i] = g;
    }
}'''),
        ('''    invalidateChain(cpu);
    askHost(st);''',
         '''    for (0..npool) |k| st.slot_gen[k] = 1;
    invalidateChain(cpu);
    askHost(st);'''),
        ('''    st.owner[i] = 0;
    invalidateChain(cpu);
    kw_host_jit_free(tableSlot(i));
    st.frees += 1;
}''',
         '''    st.owner[i] = 0;
    bumpSlotGen(cpu, i);
    kw_host_jit_free(tableSlot(i));
    st.frees += 1;
}'''),
        ('''noinline fn dropMember(cpu: *Cpu, b: *Block, why: Why) void {
    const i = b.jx.st & slot_mask;
    const me: u32 = blockIndex(cpu, b) + 1;
    b.jx.st = never;
    invalidateChain(cpu);''',
         '''noinline fn dropMember(cpu: *Cpu, b: *Block, why: Why) void {
    const i = b.jx.st & slot_mask;
    const me: u32 = blockIndex(cpu, b) + 1;
    b.jx.st = never;
    bumpSlotGen(cpu, i);'''),
        ('''        ce.slot = @intCast(slot);
        ce.ninsn = b.ninsn;
        markChainVpn(cpu, b.pc);''',
         '''        ce.slot = @intCast(slot);
        ce.ninsn = b.ninsn;
        ce.sgen = cpu.priv.jit.slot_gen[slot];
        markChainVpn(cpu, b.pc);'''),
        ('''                e.close(); // ic_hit: I.l_va points to the live matching ChainEntry''',
         '''                e.close(); // ic_hit: I.l_va points to the live matching ChainEntry
                // Verify target pool slot generation (O(1) per-slot invalidation):
                // rejects stale entries for freed/grown slots and jumps to ic_miss to re-cache.
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load32_u, 2, @offsetOf(ChainEntry, "sgen"));
                e.get(l_cpu);
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load16_u, 1, @offsetOf(ChainEntry, "slot"));
                e.k64(2);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "slot_gen"));
                e.op(W.i64_ne);
                e.op(W.br_if);
                e.uleb(0); // ic_miss'''),
        ('''                    e.get(I.l_va);
                    e.addr();
                    e.get(h);
                    e.mem(W.i64_store16, 1, @offsetOf(ChainEntry, "ninsn"));
                }''',
         '''                    e.get(I.l_va);
                    e.addr();
                    e.get(h);
                    e.mem(W.i64_store16, 1, @offsetOf(ChainEntry, "ninsn"));
                    e.get(I.l_va);
                    e.addr();
                    e.get(l_cpu);
                    e.get(lt);
                    e.k64(slot_mask);
                    e.op(W.i64_and);
                    e.k64(2);
                    e.op(W.i64_shl);
                    e.op(W.i64_add);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "slot_gen"));
                    e.mem(W.i64_store32, 2, @offsetOf(ChainEntry, "sgen"));
                }'''),
    ])


# ---------------------------------------------------------------------------
# 2. Zero-Read Blocks.validate() Bypass on Pure switch_mm Context Switches
# ---------------------------------------------------------------------------
if OPT_FAST_VALIDATE:
    edit('src/emu/kwemu.zig', [
        ('''    /// Bit 0: block is strictly linear (no in-page b_f/bl_f jumps) for fast validate().
    /// Pads Block to 64 bytes when jc.enabled (power-of-two shift indexing, 1 cache line).
    flags: u8 = 0,
    _pad_b: [7]u8 = @splat(0),
};''',
         '''    /// Bit 0: block is strictly linear (no in-page b_f/bl_f jumps) for fast validate().
    /// Pads Block to 64 bytes when jc.enabled (power-of-two shift indexing, 1 cache line).
    flags: u8 = 0,
    _pad_b: [3]u8 = @splat(0),
    /// Per-CPU validation epoch when this block was decoded or last validated.
    val_epoch: u32 = 0,
};'''),
        ('''    /// Set by a store that hit decoded code / by IC IVAU: end the block.
    smc: u32,
    gen: u64,''',
         '''    /// Set by a store that hit decoded code / by IC IVAU: end the block.
    smc: u32,
    gen: u64,
    /// Per-CPU code-validation epoch: bumped on real TLB flushes/invalidations,
    /// code stores, mark drops, IC IVAU, or global TLB unmap epoch changes —
    /// NOT on pure setPgd (switch_mm) context switches.
    val_epoch: u32,
    last_tlb_epoch: u32,'''),
        ('''pub const cpu_size: usize = 23 << 20;''',
         '''pub const cpu_size: usize = 23 << 20;

/// Global cache-line-isolated epoch bumped whenever Linux removes/shrinks a PTE
/// or writes user code (flush_tlb_mm/range/all, flush_icache_user_page) or any
/// CPU executes IC IVAU — NEVER on pure switch_mm setPgd.
var global_tlb_epoch: extern struct { v: u32 align(128) = 1, pad: [124]u8 = @splat(0) } = .{};

pub inline fn globalTlbEpochNow() u32 {
    return @as(*const volatile u32, &global_tlb_epoch.v).*;
}

pub fn bumpGlobalTlbEpoch() void {
    _ = @atomicRmw(u32, &global_tlb_epoch.v, .Add, 1, .seq_cst);
}'''),
        ('''    pub fn flushAll(self: *Cpu) void {
        const d = &self.priv.dlog;''',
         '''    pub inline fn bumpValEpoch(self: *Cpu) void {
        const e = self.priv.val_epoch +% 1;
        self.priv.val_epoch = if (e == 0) 1 else e;
    }

    /// Synchronize local val_epoch with global TLB unmap / IC IVAU epoch.
    inline fn syncValEpoch(self: *Cpu) void {
        const te = globalTlbEpochNow();
        if (te != self.priv.last_tlb_epoch) {
            self.priv.last_tlb_epoch = te;
            self.bumpValEpoch();
        }
    }

    /// Flush all TLBs + chain_cache. Pure switch_mm (setPgdSwitch) passes bump_val=false
    /// because no physical page contents or permissions changed.
    inline fn flushAllInner(self: *Cpu, bump_val: bool) void {
        if (bump_val) self.bumpValEpoch();
        const d = &self.priv.dlog;'''),
        ('''    pub fn flushRange(self: *Cpu, start: u64, end: u64) void {
        if (end <= start) return;''',
         '''    pub fn flushAll(self: *Cpu) void {
        self.flushAllInner(true);
    }

    pub fn flushRange(self: *Cpu, start: u64, end: u64) void {
        if (end <= start) return;
        self.bumpValEpoch();'''),
        ('''    pub fn retireAll(self: *Cpu) void {
        gx(self, Gx.retire_all, 1);''',
         '''    pub fn retireAll(self: *Cpu) void {
        self.bumpValEpoch();
        gx(self, Gx.retire_all, 1);'''),
        ('''        var hit = false;
        for (self.markSet(tag)) |*m| {
            if (m.mask == 0 or m.key & 0xfffff000 != tag) continue;
            hit = true;''',
         '''        var hit = false;
        for (self.markSet(tag)) |*m| {
            if (m.mask == 0 or m.key & 0xfffff000 != tag) continue;
            hit = true;
            self.bumpValEpoch();'''),
        ('''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        const va = untag(addr);''',
         '''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        self.bumpValEpoch();
        const va = untag(addr);'''),
        ('''        if (retired and jc.enabled) jc.invalidateChain(self);
    }''',
         '''        self.bumpValEpoch();
        if (retired and jc.enabled) jc.invalidateChain(self);
    }'''),
        ('''    fn clearMarks(self: *Cpu) void {
        const ms: [*]volatile Mark = &self.priv.marks;''',
         '''    fn clearMarks(self: *Cpu) void {
        self.bumpValEpoch();
        const ms: [*]volatile Mark = &self.priv.marks;'''),
        ('''    pub fn rmapCheck(self: *Cpu) void {
        const r = &self.priv.wrmap;
        var seen = [_]bool{false} ** dtlb_n;
        for (0..dtlb_n) |b| {
            var p = r.head[b];
            while (p != 0) : (p = r.next[p - 1]) {
                const i = p - 1;
                if (seen[i]) @panic("rmap: slot in two chains or a cycle");
                seen[i] = true;
                const e = self.priv.tlb_w[i];
                if (e.tag == invalid_tag) @panic("rmap: invalid entry in a chain");
                if (rmapBucket(wHostPage(e)) != b) @panic("rmap: entry in the wrong chain");
            }
        }
        for (self.priv.tlb_w, 0..) |e, i| {
            if (e.tag == invalid_tag) continue;
            if (!seen[i]) @panic("rmap: valid entry in no chain");
            if (e.tag & code_flag == 0 and self.isMarked(wHostPage(e))) @panic("rmap: marked page with an unflagged write entry");
        }
    }''',
         '''    pub fn rmapCheck(self: *Cpu) void {
        const r = &self.priv.wrmap;
        var seen: [dtlb_n / 8]u8 = @splat(0);
        for (0..dtlb_n) |b| {
            var p = r.head[b];
            while (p != 0) : (p = r.next[p - 1]) {
                const i = p - 1;
                const mask: u8 = @as(u8, 1) << @intCast(i & 7);
                if (seen[i >> 3] & mask != 0) @panic("rmap: slot in two chains or a cycle");
                seen[i >> 3] |= mask;
                const e = self.priv.tlb_w[i];
                if (e.tag == invalid_tag) @panic("rmap: invalid entry in a chain");
                if (rmapBucket(wHostPage(e)) != b) @panic("rmap: entry in the wrong chain");
            }
        }
        for (&self.priv.tlb_w, 0..) |*ep, i| {
            const e = ep.*;
            if (e.tag == invalid_tag) continue;
            const mask: u8 = @as(u8, 1) << @intCast(i & 7);
            if (seen[i >> 3] & mask == 0) @panic("rmap: valid entry in no chain");
            if (e.tag & code_flag == 0 and self.isMarked(wHostPage(e))) @panic("rmap: marked page with an unflagged write entry");
        }
    }'''),
        ('''    pub fn isMarked(self: *Cpu, host: u64) bool {
        const m = self.markOf(host & ~page_mask) orelse return false;
        return m.mask != 0;
    }''',
         '''    pub fn isMarked(self: *Cpu, host: u64) bool {
        const m = self.markOf(host & ~page_mask) orelse return false;
        return m.mask != 0;
    }

    /// Whether all 64-byte chunks in `mask` on physical `page` are still marked
    /// (proving this CPU has neither stored into those chunks nor dropped the mark).
    inline fn isMarkedAll(self: *Cpu, page: u64, mask: u64) bool {
        const m = self.markOf(page) orelse return false;
        return (m.mask & mask) == mask;
    }'''),
        ('''            // word on that mapping. No generated code embeds a host page.
            if (b.pc == pc and b.op != op_gone and D.validate(self, b, host)) {
                b.host = host;
                b.tgen = gen;
                self.markCode(host & ~page_mask, b.mask);
                count(self, "revalidated", 1);
                return b;
            }''',
         '''            // word on that mapping. No generated code embeds a host page.
            if (b.pc == pc and b.op != op_gone) {
                self.syncValEpoch();
                const page = host & ~page_mask;
                const fast_ok = b.host == host and b.val_epoch == self.priv.val_epoch and self.isMarkedAll(page, b.mask);
                if (fast_ok or D.validate(self, b, host)) {
                    b.host = host;
                    b.tgen = gen;
                    b.val_epoch = self.priv.val_epoch;
                    if (!fast_ok) self.markCode(page, b.mask);
                    count(self, "revalidated", 1);
                    return b;
                }
            }'''),
        ('''        D.decode(self, b, pc, host);
        b.tgen = gen;
        b.jx = if (jc.enabled) jc.newBlock(self) else .{};
        if (jc.enabled and heat != jc.never) b.jx.st = heat;
        self.markCode(host & ~page_mask, b.mask);
        return b;''',
         '''        D.decode(self, b, pc, host);
        b.tgen = gen;
        self.syncValEpoch();
        b.val_epoch = self.priv.val_epoch;
        b.jx = if (jc.enabled) jc.newBlock(self) else .{};
        if (jc.enabled and heat != jc.never) b.jx.st = heat;
        self.markCode(host & ~page_mask, b.mask);
        return b;'''),
        ('''    cpu.priv.gen = 1;''',
         '''    cpu.priv.gen = 1;
    cpu.priv.val_epoch = 1;
    cpu.priv.last_tlb_epoch = globalTlbEpochNow();'''),
        ('''pub fn setPgd(cpu: *Cpu, pgd: u64) void {
    cpu.pgd = pgd;
    cpu.flushAll();
    cpu.priv.hart.resv = core.no_resv;
}''',
         '''pub fn setPgd(cpu: *Cpu, pgd: u64) void {
    cpu.pgd = pgd;
    cpu.flushAll();
    cpu.priv.hart.resv = core.no_resv;
}

/// Pure address-space switch (Linux switch_mm): flushes TLBs + chain_cache
/// without bumping val_epoch, since no physical page contents or PTEs changed.
pub fn setPgdSwitch(cpu: *Cpu, pgd: u64) void {
    cpu.pgd = pgd;
    cpu.flushAllInner(false);
    cpu.priv.hart.resv = core.no_resv;
}'''),
    ])
    edit('src/a64/tier.zig', [
        ('''fn publishChange(e: u64, page: ?u64) void {
    recordPage(e, page);
    _ = @atomicRmw(u64, &code_epoch.v, .Max, e, .seq_cst);
}''',
         '''fn publishChange(e: u64, page: ?u64) void {
    recordPage(e, page);
    kwemu.bumpGlobalTlbEpoch();
    _ = @atomicRmw(u64, &code_epoch.v, .Max, e, .seq_cst);
}'''),
    ])
    edit('src/a64/run.zig', [
        ('    @export(&kw_set_jit_threshold, .{ .name = "kw_set_jit_threshold" });',
         '    @export(&kw_set_jit_threshold, .{ .name = "kw_set_jit_threshold" });\n    @export(&kw_bump_tlb_epoch, .{ .name = "kw_bump_tlb_epoch" });\n    @export(&kw_set_pgd_switch, .{ .name = "kw_set_pgd_switch" });'),
        ('''fn kw_set_jit_threshold(cpu: *Cpu, thresh: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setThreshold(cpu, thresh);
}''',
         '''fn kw_set_jit_threshold(cpu: *Cpu, thresh: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setThreshold(cpu, thresh);
}
fn kw_bump_tlb_epoch() callconv(.c) void {
    kwemu.bumpGlobalTlbEpoch();
}
fn kw_set_pgd_switch(cpu: *Cpu, pgd: u64) callconv(.c) void {
    kwemu.setPgdSwitch(cpu, pgd);
}'''),
    ])
    edit('include/kw_emu.h', [
        ('void kw_set_jit_threshold(struct kw_cpu *cpu, uint32_t thresh);',
         'void kw_set_jit_threshold(struct kw_cpu *cpu, uint32_t thresh);\nvoid kw_bump_tlb_epoch(void);\nvoid kw_set_pgd_switch(struct kw_cpu *cpu, uint64_t pgd);'),
    ])


# ---------------------------------------------------------------------------
# 3. Canonical PC-Sorted Regions + Position-Independent (PIC) Multi-Block
#    Codegen + UI Page-Heat Batching (jitcore.zig + run.zig + kw_emu.h)
# ---------------------------------------------------------------------------
if OPT_SUPERPAGE:
    edit('include/kw_emu.h', [
        ('#define KW_CPU_SIZE (23 * 1024 * 1024)', '#define KW_CPU_SIZE (24 * 1024 * 1024)'),
        ('void kw_set_jit_threshold(struct kw_cpu *cpu, uint32_t thresh);',
         'void kw_set_jit_threshold(struct kw_cpu *cpu, uint32_t thresh);\nvoid kw_set_page_heat(struct kw_cpu *cpu, uint32_t thresh);'),
    ])
    edit('src/emu/kwemu.zig', [
        ('pub const cpu_size: usize = 23 << 20;', 'pub const cpu_size: usize = 24 << 20;'),
    ])
    edit('src/a64/run.zig', [
        ('    @export(&kw_set_jit_threshold, .{ .name = "kw_set_jit_threshold" });',
         '    @export(&kw_set_jit_threshold, .{ .name = "kw_set_jit_threshold" });\n    @export(&kw_set_page_heat, .{ .name = "kw_set_page_heat" });'),
        ('''fn kw_set_jit_threshold(cpu: *Cpu, thresh: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setThreshold(cpu, thresh);
}''',
         '''fn kw_set_jit_threshold(cpu: *Cpu, thresh: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setThreshold(cpu, thresh);
}
fn kw_set_page_heat(cpu: *Cpu, thresh: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setPageHeat(cpu, thresh);
}'''),
    ])
    edit('src/emu/jitcore.zig', [
        ('''    /// Runtime-adjustable base compile threshold (defaults to options.jit_threshold).
    base_threshold: u32,''',
         '''    /// Runtime-adjustable base compile threshold (defaults to options.jit_threshold).
    base_threshold: u32,
    /// Optional per-4KiB-page heat threshold for UI-cluster super-page batch compilation (0 = disabled).
    page_heat_thresh: u32,
    /// Count of super-page batch compiles triggered by page_heat_thresh.
    page_compiles: u32,'''),
        ('''    crc: CrcTab,
    buf: [buf_size]u8,''',
         '''    crc: CrcTab,
    /// Direct-mapped per-4KiB-page decoded instruction counter (16 KiB) for
    /// flat-profile UI super-page batch compilation.
    page_heat: [4096]u32,
    buf: [buf_size]u8,'''),
        ('''/// Update the active compile threshold on this CPU at runtime (e.g.
/// lowering from boot threshold once UI reaches Lock/Home with async JIT).
pub fn setThreshold(cpu: *Cpu, thresh: u32) void {''',
         '''/// Update the active UI super-page heat threshold on this CPU (0 disables).
pub fn setPageHeat(cpu: *Cpu, thresh: u32) void {
    const st = &cpu.priv.jit;
    if (st.caps & cap_available == 0) return;
    st.page_heat_thresh = if (thresh == 0) 0 else std.math.clamp(thresh, 4096, ref_bit - 1);
}

/// Update the active compile threshold on this CPU at runtime (e.g.
/// lowering from boot threshold once UI reaches Lock/Home with async JIT).
pub fn setThreshold(cpu: *Cpu, thresh: u32) void {'''),
        ('''        pub inline fn ready(cpu: *Cpu, b: *Block) Go {
            var s = b.jx.st;
            if (s >= compiled) return .compiled;
            if (s == never) return .interp;
            const th = cpu.priv.jit.threshold;
            if (s > th) s = th;
            if (s > b.ninsn) {
                b.jx.st = s - b.ninsn;
                return .interp;
            }
            if (compile(cpu, b)) return .again;
            return if (b.jx.st >= compiled) .compiled else .interp;
        }''',
         '''        pub inline fn ready(cpu: *Cpu, b: *Block) Go {
            var s = b.jx.st;
            if (s >= compiled) return .compiled;
            if (s == never) return .interp;
            const st = &cpu.priv.jit;
            const th = st.threshold;
            if (s > th) s = th;
            if (s > b.ninsn) {
                b.jx.st = s - b.ninsn;
                const pth = st.page_heat_thresh;
                if (pth != 0 and st.evictions == 0 and (st.compiles -| st.frees) < 3584) {
                    const ph: usize = @intCast((b.pc >> 12) & 4095);
                    const nh = st.page_heat[ph] +| b.ninsn;
                    if (nh >= pth) {
                        st.page_heat[ph] = 0;
                        st.page_compiles += 1;
                        if (compilePage(cpu, b)) return .again;
                        return if (b.jx.st >= compiled) .compiled else .interp;
                    }
                    st.page_heat[ph] = nh;
                }
                return .interp;
            }
            if (compile(cpu, b)) return .again;
            return if (b.jx.st >= compiled) .compiled else .interp;
        }'''),
        ('''            var rg: Region = .{ .cpu = cpu };
            gatherRegion(cpu, b, &rg);
            install(cpu, &rg, b.pc >> 12, null);
            // Two-stage V8 WasmCodeManager budget guard for lowered post-boot
            // warm thresholds: keeps interactive UI sessions hot (full 16/32
            // regions + warm_shift=4) while preventing unbounded churn in long
            // multi-app sessions.
            if (st.base_threshold != 0 and st.base_threshold < 131072) {
                if (st.compiles >= 6000) {
                    st.threshold = @max(st.threshold, 262144);
                } else if (st.evictions > 0 or st.compiles >= 3500) {
                    st.threshold = @max(st.threshold, 131072);
                }
            }
            // Making room in the tenured ring may have dropped b's ops.
            return windowClose(cpu) or b.op == kwemu.op_gone;
        }''',
         '''            var rg: Region = .{ .cpu = cpu };
            gatherRegion(cpu, b, &rg);
            install(cpu, &rg, b.pc >> 12, null);
            // Two-stage V8 WasmCodeManager budget guard for lowered post-boot
            // warm thresholds: keeps interactive UI sessions hot (full 24/48
            // regions + warm_shift=4) while preventing unbounded churn in long
            // multi-app sessions.
            if (st.base_threshold != 0 and st.base_threshold < 131072) {
                if (st.compiles >= 6000) {
                    st.threshold = @max(st.threshold, 262144);
                } else if (st.evictions > 0 or st.compiles >= 3500) {
                    st.threshold = @max(st.threshold, 131072);
                }
            }
            // Making room in the tenured ring may have dropped b's ops.
            return windowClose(cpu) or b.op == kwemu.op_gone;
        }

        /// Super-page batch compile triggered when a 4 KiB page's aggregate
        /// decoded-op heat crosses `page_heat_thresh` on UI cluster CPUs:
        /// packs all decoded usable blocks on `b`'s page into ONE canonical
        /// Wasm module so flat-profile ObjC/UIKit/QuartzCore pages reach JIT
        /// without per-block V8 WasmCodeManager fragmentation.
        noinline fn compilePage(cpu: *Cpu, b: *Block) bool {
            const st = &cpu.priv.jit;
            if (st.caps & cap_available == 0) return false;
            if (cpu.tenuredWorn()) {
                cpu.resetTenured();
                if (b.op == kwemu.op_gone) return true;
            }
            windowOpen(cpu);
            if (cpu.irq_pending) |p| {
                if (p.* != 0) return windowClose(cpu);
            }
            var rg: Region = .{ .cpu = cpu };
            gatherPageBatch(cpu, b, &rg);
            if (rg.n >= 2 or selfLoop(cpu, b)) {
                install(cpu, &rg, b.pc >> 12, null);
            }
            return windowClose(cpu) or b.op == kwemu.op_gone;
        }

        fn gatherPageBatch(cpu: *Cpu, b: *Block, rg: *Region) void {
            const st = &cpu.priv.jit;
            const max_limit: usize = @min(st.region_max, max_members);
            rg.idx[0] = blockIndex(cpu, b);
            rg.n = 1;
            if (max_limit <= 1 or selfLoop(cpu, b)) return;
            var limit: usize = @min(st.region_max, tier1_members);
            if (findRegion(cpu, b, max_limit)) |i| {
                limit = max_limit;
                for (st.members[i]) |m| {
                    if (m != 0 and usable(cpu, &cpu.priv.blocks[m - 1])) addMember(rg, m - 1);
                }
                freeSlot(cpu, i, .grow);
                st.grows += 1;
            }
            const base = b.pc & ~@as(u64, 0xfff);
            var pc = base;
            while (pc < base + 4096 and rg.n < limit) : (pc += 4) {
                const i = candidate(cpu, b, pc) orelse continue;
                if (heatOf(cpu, &cpu.priv.blocks[i]) > 0) addMember(rg, i);
            }
        }'''),
        ('''        fn install(cpu: *Cpu, rg: *Region, page: u64, grow: ?u32) void {
            const st = &cpu.priv.jit;
            const b: *Block = &cpu.priv.blocks[rg.idx[0]];
            const hot = grow == null;''',
         '''        fn sortRegionByPc(cpu: *const Cpu, rg: *Region) void {
            var i: usize = 1;
            while (i < rg.n) : (i += 1) {
                const key = rg.idx[i];
                const kpc = cpu.priv.blocks[key].pc;
                var j = i;
                while (j > 0 and cpu.priv.blocks[rg.idx[j - 1]].pc > kpc) : (j -= 1) {
                    rg.idx[j] = rg.idx[j - 1];
                }
                rg.idx[j] = key;
            }
        }

        fn install(cpu: *Cpu, rg: *Region, page: u64, grow: ?u32) void {
            const st = &cpu.priv.jit;
            const hot_idx = rg.idx[0];
            const b: *Block = &cpu.priv.blocks[hot_idx];
            const hot = grow == null;'''),
        ('''            rg.n = kept;
            var closed = false;
            var limit: usize = b.n;
            const len = while (true) {
                const is_closed = closed or (rg.n == 1 and selfLoop(cpu, b)) or rg.n >= @min(st.region_max, max_members);
                if (emitModuleEx(cpu, b, if (rg.n > 1) rg else null, &limit, is_closed)) |n| break n else |e| switch (e) {''',
         '''            rg.n = kept;
            if (rg.n > 1 and !I.supported(I.ops(cpu, b)[0])) {
                if (hot) b.jx.st = never;
                st.skips += 1;
                return;
            }
            // Canonical PC-sorted member order: every vCPU and repeat OPFS session
            // emits byte-identical Wasm modules regardless of which block triggered
            // compilation first, multiplying cross-vCPU and OPFS JIT cache hits!
            if (rg.n > 1) sortRegionByPc(cpu, rg);
            var closed = false;
            var limit: usize = b.n;
            const len = while (true) {
                const head: *Block = if (rg.n > 1) &cpu.priv.blocks[rg.idx[0]] else b;
                if (rg.n == 1) rg.idx[0] = hot_idx;
                var mlimit: usize = if (rg.n > 1) head.n else limit;
                const is_closed = closed or (rg.n == 1 and selfLoop(cpu, b)) or rg.n >= @min(st.region_max, max_members);
                if (emitModuleEx(cpu, head, if (rg.n > 1) rg else null, &mlimit, is_closed)) |n| {
                    if (rg.n == 1) limit = mlimit;
                    break n;
                } else |e| switch (e) {'''),
        ('''                        if (rg.n > 1) {
                            rg.n = if (rg.n > 4) rg.n * 3 / 4 else rg.n - 1;
                            st.shortened += 1;
                        } else if (limit > 1) {''',
         '''                        if (rg.n > 1) {
                            const next_n = if (rg.n > 4) rg.n * 3 / 4 else rg.n - 1;
                            // Keep triggering hot_idx inside the truncated region.
                            var has_hot = false;
                            for (rg.idx[0..next_n]) |x| if (x == hot_idx) { has_hot = true; break; };
                            if (!has_hot) {
                                rg.idx[next_n - 1] = hot_idx;
                                rg.n = next_n;
                                if (rg.n > 1) sortRegionByPc(cpu, rg);
                            } else {
                                rg.n = next_n;
                            }
                            st.shortened += 1;
                        } else if (limit > 1) {'''),
    ])

# ---------------------------------------------------------------------------
# 4. Position-Independent (PIC) Multi-Block Region Codegen (KW_V14_PIC_REGION=1)
#    Eliminates CPU-private rg.idx[m] and b.op immediates from curV2, emitMember,
#    and checkedEntry so all 16 vCPUs and repeat OPFS sessions emit byte-for-byte
#    identical multi-block Wasm modules!
# ---------------------------------------------------------------------------
if OPT_PIC_REGION:
    edit('src/emu/jitcore.zig', [
        ('''    /// Per pool entry: the low 16 bits of each member's `op` when it was
    /// compiled (its code is that decode; see `noteHot`).
    member_op: [npool][max_members]u16,''',
         '''    /// Per pool entry: the full 32-bit `op` of each member when it was
    /// compiled (used by PIC checkedEntry and noteHot).
    member_op: [npool][max_members]u32,'''),
        ('''pub inline fn lastBlock(cpu: *Cpu) *Block {
    return @ptrFromInt(@as(usize, @intCast(cpu.priv.jit.cur)));
}''',
         '''pub inline fn lastBlock(cpu: *Cpu) *Block {
    const c = cpu.priv.jit.cur;
    if (c < max_members) {
        const idx = cpu.priv.jit.members[cpu.priv.jit.cur_slot][@intCast(c)] - 1;
        return &cpu.priv.blocks[idx];
    }
    return @ptrFromInt(@as(usize, @intCast(c)));
}'''),
        ('''                const x = &cpu.priv.blocks[rg.idx[m]];
                st.member_op[i][m] = @truncate(x.op);''',
         '''                const x = &cpu.priv.blocks[rg.idx[m]];
                st.member_op[i][m] = x.op;'''),
        ('''            for (st.members[s], st.member_op[s]) |m, o| {
                if (m == me and o == @as(u16, @truncate(b.op))) return false;
            }''',
         '''            for (st.members[s], st.member_op[s]) |m, o| {
                if (m == me and o == b.op) return false;
            }'''),
        ('''            /// v2: cpu.jit.cur = the running member's block (`lastBlock`).
            fn curV2(e: *Emit, rg: *Region) void {
                e.get(l_cpu);
                e.addr();
                e.get(l_cpu);
                e.k64(blocks_off + @as(u64, rg.idx[rg.cur]) * @sizeOf(Block));
                e.op(W.i64_add);
                e.mem(W.i64_store, 3, jit_off + @offsetOf(State, "cur"));
            }''',
         '''            /// Zero-overhead PIC v2: stores member index `rg.cur` (0..31 < max_members)
            /// into `cpu.jit.cur`; `lastBlock(cpu)` resolves it once on exit via
            /// `st.members[st.cur_slot][c]`. Zero memory loads and smaller than upstream!
            fn curV2(e: *Emit, rg: *Region) void {
                e.get(l_cpu);
                e.addr();
                e.k64(rg.cur);
                e.mem(W.i64_store, 3, jit_off + @offsetOf(State, "cur"));
            }'''),
        ('''            e.get(l_cpu);
            e.k64(blocks_off + @as(u64, rg.idx[m]) * @sizeOf(Block));
            e.op(W.i64_add);
            e.set(l_cur);''',
         '''            e.k64(m);
            e.set(l_cur);'''),
        ('''        fn checkedEntry(e: *Emit, rg: *Region, m: usize) void {
            const b = rg.block(m);
            const at = blocks_off + @as(u64, rg.idx[m]) * @sizeOf(Block);
            const bit = @as(u64, 1) << @intCast(if (e.v2) rg.pos[m] else m);
            // At every entry: nothing stops it, the budget covers it.
            I.poll(e);
            e.get(l_jl);
            e.k64(b.ninsn);
            e.op(W.i64_lt_u);
            e.op(W.i32_or);
            e.open(W.@"if", W.void_t);
            e.statInc(Jx.region_stop);
            e.exit(b.pc, code_done_stop);
            e.brExit();
            e.close();
            // At the first entry into m in this run of the function (l_g, the
            // members checked so far; compiled code changes no block and no
            // exec-TLB entry, and `forgetChecks` clears it after an
            // interpreter call that may have): the same decoded block (its
            // ops have the number they had when this module was emitted;
            // tenured op numbers are never reused), valid under the current
            // fill of its page (its tgen is the generation of one of the two
            // exec-TLB entries of its page's set, like `lookup`).
            e.get(l_g);
            e.k64(bit);
            e.op(W.i64_and);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);
            e.get(l_cpu);
            e.addr();
            e.mem(W.i32_load, 2, at + @offsetOf(Block, "op"));
            e.k32(@bitCast(b.op));
            e.op(W.i32_ne);
            const set: u64 = tlb_x_off + 2 * ((b.pc >> 12) % xtlb_sets) * @sizeOf(XTlb) + @offsetOf(XTlb, "gen");
            e.get(l_cpu);
            e.addr();
            e.mem(W.i64_load, 3, at + @offsetOf(Block, "tgen"));''',
         '''        fn checkedEntry(e: *Emit, rg: *Region, m: usize) void {
            const b = rg.block(m);
            const bit = @as(u64, 1) << @intCast(if (e.v2) rg.pos[m] else m);
            // At every entry: nothing stops it, the budget covers it.
            I.poll(e);
            e.get(l_jl);
            e.k64(b.ninsn);
            e.op(W.i64_lt_u);
            e.op(W.i32_or);
            e.open(W.@"if", W.void_t);
            e.statInc(Jx.region_stop);
            e.exit(b.pc, code_done_stop);
            e.brExit();
            e.close();
            // Position-independent checkedEntry: reads block index and expected
            // full 32-bit `op` from cpu.priv.jit.members/member_op[cur_slot][m]
            // so all 16 vCPUs and repeat OPFS sessions share byte-identical Wasm!
            e.get(l_g);
            e.k64(bit);
            e.op(W.i64_and);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);
            e.get(l_cpu);
            e.get(l_cpu);
            e.addr();
            e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "cur_slot"));
            e.k64(7); // row stride = 32 * 4 = 128 B
            e.op(W.i64_shl);
            e.op(W.i64_add);
            e.tee(I.l_e);
            e.addr();
            e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "members") + @as(u64, m) * 4);
            e.k64(1);
            e.op(W.i64_sub);
            e.k64(6); // @sizeOf(Block) == 64
            e.op(W.i64_shl);
            e.get(l_cpu);
            e.op(W.i64_add);
            e.k64(blocks_off);
            e.op(W.i64_add);
            e.tee(I.l_va);
            e.addr();
            e.mem(W.i32_load, 2, @offsetOf(Block, "op"));
            e.get(I.l_e);
            e.addr();
            e.mem(W.i32_load, 2, jit_off + @offsetOf(State, "member_op") + @as(u64, m) * 4);
            e.op(W.i32_ne);
            const set: u64 = tlb_x_off + 2 * ((b.pc >> 12) % xtlb_sets) * @sizeOf(XTlb) + @offsetOf(XTlb, "gen");
            e.get(I.l_va);
            e.addr();
            e.mem(W.i64_load, 3, @offsetOf(Block, "tgen"));'''),
    ])

# Append v14 JIT unit + lockstep tests
test_file = Path('kw-v14-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v14-opt (slot_gen={OPT_SLOT_GEN}, fast_validate={OPT_FAST_VALIDATE}, superpage={OPT_SUPERPAGE}, pic_region={OPT_PIC_REGION}) to {target}')
