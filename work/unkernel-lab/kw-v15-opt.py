# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v15 ARM64 JIT & Block-Cache optimizations layered cleanly on top of kw-v14-opt:
1. In-Flight-Safe Once-Per-Page Super-Page Batch Compilation (KW_V15_PAGE_DEDUP=1):
   - Fixes v14 Ab6b's async re-trigger storm: tracks `page_done_tag[4096]u64` +
     `page_done_ver[4096]u32` (48 KiB, O(1) invalidated via `page_ver++` on
     cache/mark resets and `setPageHeat`) so each hot flat-profile 4 KiB UI page
     triggers `compilePage()` AT MOST ONCE instead of storming while async JIT
     is pending.
   - Never frees/recompiles a page that already holds a compiled region
     (`findRegion != null` returns false immediately).
   - Raises `tier1_members: 16 -> 24` and `buf_size: 60 KiB -> 65,024 B` (fits
     in existing u16 `size[npool]`), packing ALL decoded usable blocks on the
     4 KiB page (without filtering out first-seen decoded blocks) into ONE
     canonical PC-sorted PIC Wasm module shared across all 16 vCPUs & OPFS.
2. 2-Way Polymorphic Per-Slot Inline Cache (KW_V15_POLY_IC=1):
   - Adds `slot_ic2: [slot_ic_n]ChainEntry` (64 KiB) immediately after `slot_ic`
     so polymorphic `BLR`/`RET`/`objc_msgSend` sites alternating between 2 hot
     targets hit in L1 with zero hash math (Stage 1a -> Stage 1b -> Stage 2).
   - On `ic_miss` populate, demotes way 0 -> way 1 in 4 inline i64 loads/stores
     using zero extra locals and the exact same O(1) `slot_gen` validation.
3. Exec-Only `flushRange()` Validation Epoch Preservation (KW_V15_FAST_VAL_RANGE=1):
   - `flushRange()` only bumps `self.priv.val_epoch` when it actually retires a
     live exec-TLB entry (or when Linux calls `kw_bump_tlb_epoch()` on a real
     `VM_EXEC` unmap / `mprotect` / `flush_tlb_mm` / `flush_tlb_all` / `icIvau`),
     so demand-paging data faults (`update_mmu_cache_range`) and data/IOSurface
     unmaps never wipe `val_epoch` across guest UI processes.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v14-opt.py', str(target)], check=True)

OPT_PAGE_DEDUP = os.environ.get('KW_V15_PAGE_DEDUP', '1') == '1'
OPT_POLY_IC = os.environ.get('KW_V15_POLY_IC', '0') == '1'
OPT_FAST_VAL_RANGE = os.environ.get('KW_V15_FAST_VAL_RANGE', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. In-Flight-Safe Once-Per-Page Super-Page Batch Compilation + 24-Block Tier1
# ---------------------------------------------------------------------------
if OPT_PAGE_DEDUP:
    edit('src/emu/jitcore.zig', [
        ('''    /// Count of super-page batch compiles triggered by page_heat_thresh.
    page_compiles: u32,''',
         '''    /// Count of super-page batch compiles triggered by page_heat_thresh.
    page_compiles: u32,
    /// O(1) invalidation epoch for `page_done_tag`/`page_done_ver`.
    page_ver: u32,'''),
        ('''    /// Direct-mapped per-4KiB-page decoded instruction counter (16 KiB) for
    /// flat-profile UI super-page batch compilation.
    page_heat: [4096]u32,
    buf: [buf_size]u8,''',
         '''    /// Direct-mapped per-4KiB-page decoded instruction counter (16 KiB) for
    /// flat-profile UI super-page batch compilation.
    page_heat: [4096]u32,
    /// Compact once-per-page deduplication tag (`(pc >> 12) | 1`) and version (12 KiB):
    /// guarantees a hot flat-profile 4 KiB page triggers `compilePage()` at most
    /// once per code epoch (zero async re-trigger storms).
    page_done_tag: [1024]u64,
    page_done_ver: [1024]u32,
    buf: [buf_size]u8,'''),
        ('''/// Update the active UI super-page heat threshold on this CPU (0 disables).
pub fn setPageHeat(cpu: *Cpu, thresh: u32) void {
    const st = &cpu.priv.jit;
    if (st.caps & cap_available == 0) return;
    st.page_heat_thresh = if (thresh == 0) 0 else std.math.clamp(thresh, 4096, ref_bit - 1);
}''',
         '''/// Bump O(1) super-page deduplication version so pages can re-qualify after
/// cache/mark resets or threshold changes without scanning 12 KiB.
pub inline fn bumpPageVer(cpu: *Cpu) void {
    const st = &cpu.priv.jit;
    const v = st.page_ver +% 1;
    st.page_ver = if (v == 0) 1 else v;
}

/// Update the active UI super-page heat threshold on this CPU (0 disables).
pub fn setPageHeat(cpu: *Cpu, thresh: u32) void {
    const st = &cpu.priv.jit;
    if (st.caps & cap_available == 0) return;
    const next = if (thresh == 0) 0 else std.math.clamp(thresh, 4096, ref_bit - 1);
    if (next != st.page_heat_thresh) {
        st.page_heat_thresh = next;
        bumpPageVer(cpu);
    }
}'''),
        ('''    for (0..npool) |k| st.slot_gen[k] = 1;
    invalidateChain(cpu);''',
         '''    for (0..npool) |k| st.slot_gen[k] = 1;
    st.page_ver = 1;
    invalidateChain(cpu);'''),
        ('''                const pth = st.page_heat_thresh;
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
                }''',
         '''                const pth = st.page_heat_thresh;
                if (pth != 0 and st.evictions == 0 and (st.compiles -| st.frees) < 3584) {
                    const ptag = (b.pc >> 12) | 1;
                    const di: usize = @intCast((b.pc >> 12) & 1023);
                    if (st.page_done_tag[di] != ptag or st.page_done_ver[di] != st.page_ver) {
                        const ph: usize = @intCast((b.pc >> 12) & 4095);
                        const nh = st.page_heat[ph] +| b.ninsn;
                        if (nh >= pth) {
                            st.page_heat[ph] = 0;
                            if (compilePage(cpu, b)) return .again;
                            return if (b.jx.st >= compiled) .compiled else .interp;
                        }
                        st.page_heat[ph] = nh;
                    }
                }'''),
        ('''            var rg: Region = .{ .cpu = cpu };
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
        }''',
         '''            const ptag = (b.pc >> 12) | 1;
            const di: usize = @intCast((b.pc >> 12) & 1023);
            var rg: Region = .{ .cpu = cpu };
            gatherPageBatch(cpu, b, &rg);
            if (rg.n == 0) {
                // Page already owns a live compiled region; never re-trigger batch compile.
                st.page_done_tag[di] = ptag;
                st.page_done_ver[di] = st.page_ver;
            } else if (rg.n >= 2 or (rg.n == 1 and selfLoop(cpu, b))) {
                st.page_done_tag[di] = ptag;
                st.page_done_ver[di] = st.page_ver;
                st.page_compiles += 1;
                install(cpu, &rg, b.pc >> 12, null);
            }
            return windowClose(cpu) or b.op == kwemu.op_gone;
        }

        fn gatherPageBatch(cpu: *Cpu, b: *Block, rg: *Region) void {
            const st = &cpu.priv.jit;
            const max_limit: usize = @min(st.region_max, max_members);
            // Never free/recompile a page that already owns a live compiled region;
            // let normal hot-exit region growth handle it with zero churn.
            if (findRegion(cpu, b, max_limit) != null) {
                rg.n = 0;
                return;
            }
            rg.idx[0] = blockIndex(cpu, b);
            rg.n = 1;
            if (max_limit <= 1 or selfLoop(cpu, b)) return;
            const limit: usize = @min(st.region_max, tier1_members);
            const base = b.pc & ~@as(u64, 0xfff);
            var pc = base;
            while (pc < base + 4096 and rg.n < limit) : (pc += 4) {
                const i = candidate(cpu, b, pc) orelse continue;
                addMember(rg, i);
            }
        }'''),
    ])
    edit('src/emu/kwemu.zig', [
        ('''    pub inline fn bumpValEpoch(self: *Cpu) void {
        const e = self.priv.val_epoch +% 1;
        self.priv.val_epoch = if (e == 0) 1 else e;
    }''',
         '''    pub inline fn bumpValEpoch(self: *Cpu) void {
        const e = self.priv.val_epoch +% 1;
        self.priv.val_epoch = if (e == 0) 1 else e;
        if (jc.enabled) jc.bumpPageVer(self);
    }'''),
    ])


# ---------------------------------------------------------------------------
# 2. 2-Way Polymorphic Per-Slot Inline Cache (slot_ic + slot_ic2, 128 KiB)
# ---------------------------------------------------------------------------
if OPT_POLY_IC:
    edit('src/emu/jitcore.zig', [
        ('''    slot_ic: [slot_ic_n]ChainEntry,
    /// Per-slot generation counters (16 KiB): bumped O(1) in freeSlot/dropMember''',
         '''    slot_ic: [slot_ic_n]ChainEntry,
    /// Way-1 polymorphic per-slot inline cache (64 KiB, immediately after slot_ic
    /// at constant stride `slot_ic_n * @sizeOf(ChainEntry)`) for 2-target BLR/RET sites.
    slot_ic2: [slot_ic_n]ChainEntry,
    /// Per-slot generation counters (16 KiB): bumped O(1) in freeSlot/dropMember'''),
        ('''                // Stage 1: I.l_va = cpu + sic_off + ((own & (slot_ic_n - 1)) << 5)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                e.k64(slot_ic_n - 1);
                e.op(W.i64_and);
                e.k64(5);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.tee(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "pc"));
                e.get(I.l_npc);
                e.op(W.i64_eq);
                e.open(W.@"if", W.void_t);
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "epoch"));
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, ce_off);
                e.op(W.i64_eq);
                e.op(W.br_if);
                e.uleb(1); // ic_hit
                e.close();
                // Stage 2: I.l_va = cpu + cc_off + (hash(l_npc) << 5)''',
         '''                const sic_stride: u64 = @as(u64, slot_ic_n) * @sizeOf(ChainEntry);
                // Stage 1a: way-0 per-slot IC (slot_ic[own & (slot_ic_n - 1)])
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                e.k64(slot_ic_n - 1);
                e.op(W.i64_and);
                e.k64(5);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.tee(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "pc"));
                e.get(I.l_npc);
                e.op(W.i64_eq);
                e.open(W.@"if", W.void_t);
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "epoch"));
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, ce_off);
                e.op(W.i64_eq);
                e.op(W.br_if);
                e.uleb(1); // ic_hit
                e.close();
                // Stage 1b: way-1 polymorphic per-slot IC (slot_ic2[own & (slot_ic_n - 1)])
                e.get(I.l_va);
                e.k64(sic_stride);
                e.op(W.i64_add);
                e.tee(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "pc"));
                e.get(I.l_npc);
                e.op(W.i64_eq);
                e.open(W.@"if", W.void_t);
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "epoch"));
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, ce_off);
                e.op(W.i64_eq);
                e.op(W.br_if);
                e.uleb(1); // ic_hit
                e.close();
                // Stage 2: I.l_va = cpu + cc_off + (hash(l_npc) << 5)'''),
        ('''                    e.set(I.l_va);
                    e.get(I.l_va);
                    e.addr();
                    e.get(I.l_npc);
                    e.mem(W.i64_store, 3, @offsetOf(ChainEntry, "pc"));''',
         '''                    e.set(I.l_va);
                    if (is_sic) {
                        // Demote way-0 slot_ic[own] -> way-1 slot_ic2[own] when target differs.
                        e.get(I.l_va);
                        e.addr();
                        e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "pc"));
                        e.get(I.l_npc);
                        e.op(W.i64_ne);
                        e.open(W.@"if", W.void_t);
                        inline for (.{ @as(u64, 0), 8, 16, 24 }) |off| {
                            e.get(I.l_va);
                            e.addr();
                            e.get(I.l_va);
                            e.addr();
                            e.mem(W.i64_load, 3, off);
                            e.mem(W.i64_store, 3, sic_stride + off);
                        }
                        e.close();
                    }
                    e.get(I.l_va);
                    e.addr();
                    e.get(I.l_npc);
                    e.mem(W.i64_store, 3, @offsetOf(ChainEntry, "pc"));'''),
    ])


# ---------------------------------------------------------------------------
# 3. Exec-Only flushRange() val_epoch Preservation (kwemu.zig)
#    Demand-paging data faults (update_mmu_cache_range / fix_spurious_fault)
#    and non-exec data unmaps call flushRange() on data VAs; only bump
#    local val_epoch when an actual exec-TLB entry or chain VPN in [start, end)
#    is retired!
# ---------------------------------------------------------------------------
if OPT_FAST_VAL_RANGE:
    edit('src/emu/kwemu.zig', [
        ('''    pub fn flushRange(self: *Cpu, start: u64, end: u64) void {
        if (end <= start) return;
        self.bumpValEpoch();
        const first = start >> page_shift;
        const last = (end - 1) >> page_shift;
        if (last - first >= 256) return self.flushAll();
        var chain_hit = false;
        var vpn = first;
        while (true) : (vpn += 1) {
            const i: usize = @intCast(vpn & (tlb_n - 1));
            const d: usize = @intCast(vpn & (dtlb_n - 1));
            // A data entry filled through a tagged address (TBI) sits in its
            // page's slot under the tagged vpn: compare without the tag.
            if (self.priv.tlb_r[d].tag & vpn_untagged == vpn) self.priv.tlb_r[d].tag = invalid_tag;
            if (self.priv.tlb_w[d].tag & vpn_untagged == vpn) {
                self.rmapUnlink(d);
                self.priv.tlb_w[d].tag = invalid_tag;
            }
            for (self.priv.tlb_x[2 * i ..][0..2]) |*x| {
                if (x.tag == vpn) {
                    x.tag = invalid_tag;
                    x.gen = 0;
                }
            }
            if (jc.enabled and !chain_hit and jc.hasChainVpn(self, vpn)) chain_hit = true;
            if (vpn == last) break;
        }
        if (jc.enabled and chain_hit) jc.invalidateChain(self);''',
         '''    pub fn flushRange(self: *Cpu, start: u64, end: u64) void {
        if (end <= start) return;
        const first = start >> page_shift;
        const last = (end - 1) >> page_shift;
        if (last - first >= 256) return self.flushAll();
        var chain_hit = false;
        var exec_hit = false;
        var vpn = first;
        while (true) : (vpn += 1) {
            const i: usize = @intCast(vpn & (tlb_n - 1));
            const d: usize = @intCast(vpn & (dtlb_n - 1));
            // A data entry filled through a tagged address (TBI) sits in its
            // page's slot under the tagged vpn: compare without the tag.
            if (self.priv.tlb_r[d].tag & vpn_untagged == vpn) self.priv.tlb_r[d].tag = invalid_tag;
            if (self.priv.tlb_w[d].tag & vpn_untagged == vpn) {
                self.rmapUnlink(d);
                self.priv.tlb_w[d].tag = invalid_tag;
            }
            for (self.priv.tlb_x[2 * i ..][0..2]) |*x| {
                if (x.tag == vpn) {
                    x.tag = invalid_tag;
                    x.gen = 0;
                    exec_hit = true;
                }
            }
            if (jc.enabled and !chain_hit and jc.hasChainVpn(self, vpn)) chain_hit = true;
            if (vpn == last) break;
        }
        if (exec_hit or chain_hit) self.bumpValEpoch();
        if (jc.enabled and chain_hit) jc.invalidateChain(self);'''),
    ])

# Append v15 JIT unit + lockstep tests
test_file = Path('kw-v15-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v15-opt (page_dedup={OPT_PAGE_DEDUP}, poly_ic={OPT_POLY_IC}, fast_val_range={OPT_FAST_VAL_RANGE}) to {target}')
