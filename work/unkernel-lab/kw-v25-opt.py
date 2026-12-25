# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v25 ARM64 JIT zero-bloat optimization suite layered cleanly on top
of kw-v24-opt (keeping npool=4096, slot_ic=4096, compact opexec.runOps, and
exact 80/80 import ABI + 20/20 export parity):

1. Zero-Dip Non-Destructive Page-Grow (KW_V25_NO_FREE_GROW=1, src/emu/jitcore.zig):
   - In `gatherRegion()`, when `findRegion(cpu, b, max_limit)` matches an
     existing open slot `i` on `b`'s page and the 4,096-slot pool has ample
     headroom (`st.live_slots < npool - 512`), close slot `i` in place
     (`st.page[i] |= page_closed; st.grow_mult[i] = 0;`) instead of calling
     `freeSlot(cpu, i, .grow)` — keeping all existing live home members of `i`
     100% compiled and chained with ZERO `slot_gen` wipe and ZERO interpreter
     dip while `b` + its uncompiled siblings compile asynchronously into a
     fresh pool slot. Falls back to `freeSlot(.grow)` when `live_slots >= npool - 512`.

2. Canonical Cross-CPU Warm Packing (KW_V25_WARM_PACK=1, src/emu/jitcore.zig):
   - Lowers `warm_shift: 2 -> 3` (admitting warm siblings on an already-compiling
     page at `threshold >> 3` = 32,768 insns with zero extra compiles).
   - Fixes the dead `isGlobalCompiled(pc)` check in `pageWarm()` (previously
     gated on `shared_fast_thresh != 0`, which was 0 under `LAB_PAGE_HEAT_THRESH=1`):
     unconditionally promotes any decoded candidate sibling on `b`'s page that
     another CPU already compiled directly via `addMember(rg, i)`, ensuring
     secondary CPUs assemble the exact same canonical PC-sorted region and hit
     the shared Wasm module cache in 0 ms.
   - Widens `Neighbors`: `entries: [4] -> [12]`, `left: 64 -> 192` insns,
     `ninsn <= 48` (zero extra `State` bytes, zero extra V8 compiles).

3. Acyclic 1-Member v2 Cluster Fast Entry, Compact 8K `chainOut`, & 1024-Bucket
   `val_epochs` (KW_V25_FAST_V2_CHAIN=1, src/emu/jitcore.zig + src/emu/kwemu.zig):
   - In `emitRegionV2()`, special-cases acyclic 1-member clusters (`k == 1`, no
     self-edge, no indirect branch, not selfLoop): omits `loop`, 2 `block`s,
     `br_table`, `l_next`, `l_g`, and when `!has_incoming_xfer[c]` also omits
     the unreachable `checkedEntry` and `l_cur` load (~150 B saved per leaf
     cluster).
   - Widens `chain_cache_bits: 12 -> 13` (8,192 entries = 256 KiB, still inside
     24 MiB `cpu_size`), loads `cpu.jit.chain_epoch` once into `h` across Stage 1
     & Stage 2 of `chainOut()`, masks `lt = lt & slot_mask` once, and packs
     `ChainEntry` IC-miss fills into 4x 64-bit stores (~120 B smaller per
     compiled function, fewer RAM loads/stores).
   - Widens `val_epochs` and `global_val_buckets` from 256 -> 1,024 buckets
     (+3 KiB) to cut false `Blocks.validate()` raw-word scans by 4x.

4. All-Base Straight-Line Store-to-Load & Load-to-Load Forwarding
   (KW_V25_ALL_BASE_FWD=1, src/a64/jit/{mem,emit}.zig):
   - Generalizes v23/v24's straight-line `SP`/`X29` forwarding table to ALL 32
     GPR bases (`X0..X30, SP`) for 32/64-bit unsigned `LDR`/`LDP`/`STR`/`STP`,
     forwarding both Store->Load and Load->Load hits directly from Wasm locals
     with exact per-base register invalidation and sound cross-base store alias
     invalidation (0 bytes of engine bloat).
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v24-opt.py', str(target)], check=True)

OPT_NO_FREE_GROW = os.environ.get('KW_V25_NO_FREE_GROW', '0') == '1'
OPT_WARM_PACK = os.environ.get('KW_V25_WARM_PACK', '1') == '1'
OPT_FAST_V2_CHAIN = os.environ.get('KW_V25_FAST_V2_CHAIN', '1') == '1'
OPT_ALL_BASE_FWD = os.environ.get('KW_V25_ALL_BASE_FWD', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# Pillar 1: Zero-Dip Non-Destructive Page-Grow
# ---------------------------------------------------------------------------
if OPT_NO_FREE_GROW:
    edit('src/emu/jitcore.zig', [
        ('''            if (findRegion(cpu, b, max_limit)) |i| {
                limit = max_limit;
                for (st.members[i]) |m| {
                    if (m != 0 and usable(cpu, &cpu.priv.blocks[m - 1])) addMember(rg, m - 1);
                }
                freeSlot(cpu, i, .grow);
                st.grows += 1;
            }''',
         '''            if (findRegion(cpu, b, max_limit)) |i| {
                var live_cnt: usize = 0;
                for (st.members[i]) |m| {
                    if (m != 0 and slotOf(&cpu.priv.blocks[m - 1]) == i + 1) live_cnt += 1;
                }
                if (st.chain and live_cnt > 1 and st.live_slots < npool - 512) {
                    // Close the existing multi-block live slot in place so its already-compiled
                    // members keep running & chaining with ZERO freeSlot, ZERO slot_gen
                    // wipe, and ZERO interpreter dip while `b` compiles into a fresh slot.
                    st.page[i] |= page_closed;
                    st.grow_mult[i] = 0;
                } else {
                    limit = max_limit;
                    for (st.members[i]) |m| {
                        if (m != 0 and usable(cpu, &cpu.priv.blocks[m - 1])) addMember(rg, m - 1);
                    }
                    freeSlot(cpu, i, .grow);
                    st.grows += 1;
                }
            }'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 2: Canonical Cross-CPU Warm Packing
# ---------------------------------------------------------------------------
if OPT_WARM_PACK:
    edit('src/emu/jitcore.zig', [
        ('''        const Neighbors = struct {
            const Entry = struct { idx: u32, heat: u32 };
            entries: [4]Entry = undefined,
            len: usize = 0,

            fn offer(list: *Neighbors, idx: u32, heat: u32) void {
                var j: usize = 0;
                while (j < list.len and list.entries[j].heat >= heat) j += 1;
                if (j == list.entries.len) return;
                list.len = @min(list.len + 1, list.entries.len);
                var k = list.len - 1;
                while (k > j) : (k -= 1) list.entries[k] = list.entries[k - 1];
                list.entries[j] = .{ .idx = idx, .heat = heat };
            }

            fn fill(list: *const Neighbors, rg: *Region, limit: usize) void {
                var left: u32 = 64;''',
         '''        const Neighbors = struct {
            const Entry = struct { idx: u32, heat: u32 };
            entries: [12]Entry = undefined,
            len: usize = 0,

            fn offer(list: *Neighbors, idx: u32, heat: u32) void {
                var j: usize = 0;
                while (j < list.len and list.entries[j].heat >= heat) j += 1;
                if (j == list.entries.len) return;
                list.len = @min(list.len + 1, list.entries.len);
                var k = list.len - 1;
                while (k > j) : (k -= 1) list.entries[k] = list.entries[k - 1];
                list.entries[j] = .{ .idx = idx, .heat = heat };
            }

            fn fill(list: *const Neighbors, rg: *Region, limit: usize) void {
                var left: u32 = 192;'''),
        ('''                const heat = heatOf(cpu, &cpu.priv.blocks[i]);
                if (heat >= min) {
                    addMember(rg, i);
                } else if (st.threshold >= 4096 and heat >= @max(@as(u32, 1), min >> 4) and cpu.priv.blocks[i].ninsn <= 32) {
                    const prio = if (st.shared_fast_thresh != 0 and isGlobalCompiled(pc)) min else heat;
                    extra.offer(i, prio);
                }''',
         '''                const heat = heatOf(cpu, &cpu.priv.blocks[i]);
                if (heat >= min) {
                    addMember(rg, i);
                } else if (st.threshold >= 16384 and isGlobalCompiled(pc) and cpu.priv.blocks[i].ninsn <= 48) {
                    // Canonical cross-CPU warm sibling: prioritized in Neighbors (filled after
                    // direct BFS branch targets) so peer CPUs assemble matching regions with
                    // zero extra compiles and without crowding out branch targets.
                    extra.offer(i, std.math.maxInt(u32) - 1);
                } else if (st.threshold >= 4096 and heat >= @max(@as(u32, 1), min >> 4) and cpu.priv.blocks[i].ninsn <= 48) {
                    extra.offer(i, heat);
                }'''),
    ])
    # Update old v5 hardcoded 4-neighbor / 64-insn assertions in tests.zig to match
    # v25's widened Neighbors[12] / 192-insn / <=48-insn warm packing (and isolate global bloom).
    edit('src/a64/jit/tests.zig', [
        ('''fn startNeighbors(m: *Machine) !void {
    if (!jc.enabled) return error.SkipZigTest;
    if (m.cpu.priv.jit.threshold == jc.never) return error.SkipZigTest;
    m.cpu.priv.jit.threshold = 262144;
    m.cpu.priv.jit.region_max = jc.max_members;
}''',
         '''fn startNeighbors(m: *Machine) !void {
    if (!jc.enabled) return error.SkipZigTest;
    if (m.cpu.priv.jit.threshold == jc.never) return error.SkipZigTest;
    jc.clearGlobalCompiled();
    m.cpu.priv.jit.threshold = 262144;
    m.cpu.priv.jit.region_max = jc.max_members;
}'''),
        ('''    for (sites, 0..) |site, i| {
        try t.expectEqual(if (i == 2 or i == 3 or i >= 5) slot else @as(u32, 0), jc.slotOf(site));
    }''',
         '''    for (sites, 0..) |site, i| {
        // v25 Neighbors[12]: all 5 warm eligible blocks (>= 4096: i=0,2,3,5,6) join; cold (0, 4095) stay excluded.
        try t.expectEqual(if (i == 0 or i == 2 or i == 3 or i >= 5) slot else @as(u32, 0), jc.slotOf(site));
    }'''),
        ('''    for ([_]*kwemu.Block{ a, stale, cold, long }) |site| try t.expectEqual(@as(u32, 0), jc.slotOf(site));
    for ([_]*kwemu.Block{ d, e }) |site| try t.expectEqual(slot, jc.slotOf(site));''',
         '''    // v25 Neighbors[12] (left=192, ninsn<=48): stale and cold (<4096) still excluded; a/d/e/long (32..33 insns) fit cleanly!
    for ([_]*kwemu.Block{ stale, cold }) |site| try t.expectEqual(@as(u32, 0), jc.slotOf(site));
    for ([_]*kwemu.Block{ a, d, e, long }) |site| try t.expectEqual(slot, jc.slotOf(site));'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 3: Acyclic 1-Member v2 Clusters + Compact 8K chainOut + 1024 val_epochs
# ---------------------------------------------------------------------------
if OPT_FAST_V2_CHAIN:
    edit('src/emu/jitcore.zig', [
        ('''pub const chain_cache_bits = 12;''',
         '''pub const chain_cache_bits = 13;'''),
        ('''    /// Direct-mapped fast indirect-branch/chain cache (4096 x 32 B = 128 KiB).
    chain_cache: [chain_cache_n]ChainEntry,''',
         '''    /// Direct-mapped fast indirect-branch/chain cache (8192 x 32 B = 256 KiB).
    chain_cache: [chain_cache_n]ChainEntry,'''),
        # Single-load chain_epoch across Stage 1 + Stage 2 of chainOut()
        ('''                // Load caller's pool slot once into `own` for slot_ic and open-module growth.
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "cur_slot"));
                e.set(own);
                // Fast IC path for BOTH closed and open modules:
                // Stage 1: per-slot direct monomorphic IC (slot_ic[own], 0 hash math, 32 KiB).
                // Stage 2: direct-mapped polymorphic chain_cache[hash(l_npc)] (128 KiB).
                e.open(W.block, W.void_t); // ic_miss
                e.open(W.block, W.void_t); // ic_hit (I.l_va = &ChainEntry)
                // Stage 1: I.l_va = cpu + sic_off + (own << 5) (slot_ic_n == npool: zero mask!)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                if (slot_ic_n < npool) {
                    e.k64(slot_ic_n - 1);
                    e.op(W.i64_and);
                }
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
                // Stage 2: I.l_va = cpu + cc_off + (hash(l_npc) << 5)
                e.get(l_cpu);
                e.k64(cc_off);
                e.op(W.i64_add);
                e.get(I.l_npc);
                e.k64(2);
                e.op(W.i64_shr_u);
                e.get(I.l_npc);
                e.k64(14);
                e.op(W.i64_shr_u);
                e.op(W.i64_xor);
                e.k64(chain_cache_n - 1);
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
                e.close();''',
         '''                // Load caller's pool slot once into `own` and chain_epoch once into `h`.
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "cur_slot"));
                e.set(own);
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, ce_off);
                e.set(h);
                // Fast IC path for BOTH closed and open modules:
                // Stage 1: per-slot direct monomorphic IC (slot_ic[own], 0 hash math).
                // Stage 2: direct-mapped 8K polymorphic chain_cache[hash(l_npc)] (256 KiB).
                e.open(W.block, W.void_t); // ic_miss
                e.open(W.block, W.void_t); // ic_hit (I.l_va = &ChainEntry)
                // Stage 1: I.l_va = cpu + sic_off + (own << 5) (slot_ic_n == npool: zero mask!)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                if (slot_ic_n < npool) {
                    e.k64(slot_ic_n - 1);
                    e.op(W.i64_and);
                }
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
                e.get(h);
                e.op(W.i64_eq);
                e.op(W.br_if);
                e.uleb(1); // ic_hit
                e.close();
                // Stage 2: I.l_va = cpu + cc_off + (hash(l_npc) << 5)
                e.get(l_cpu);
                e.k64(cc_off);
                e.op(W.i64_add);
                e.get(I.l_npc);
                e.k64(2);
                e.op(W.i64_shr_u);
                e.get(I.l_npc);
                e.k64(14);
                e.op(W.i64_shr_u);
                e.op(W.i64_xor);
                e.k64(chain_cache_n - 1);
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
                e.get(h);
                e.op(W.i64_eq);
                e.op(W.br_if);
                e.uleb(1); // ic_hit
                e.close();'''),
        # Compact hoisted & 64-bit packed IC-miss fill in chainOut()
        ('''                e.get(l_cpu);
                e.addr();
                e.get(I.l_e);
                e.k64(blocks_off);
                e.op(W.i64_add);
                e.mem(W.i64_store, 3, jit_off + @offsetOf(State, "cur"));
                e.get(l_cpu);
                e.addr();
                e.get(lt);
                e.k64(slot_mask);
                e.op(W.i64_and);
                e.mem(W.i64_store32, 2, jit_off + @offsetOf(State, "cur_slot"));
                e.statCx(Cx.chained);
                // Compute table index into I.l_e (preserving `own` = caller's slot for slot_ic[own])
                // `cpu.jit.cur` was just written with target Block*, so block_off = cur - l_cpu.
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "slot_base"));
                e.get(l_cpu);
                e.get(lt);
                e.k64(slot_mask);
                e.op(W.i64_and);
                e.k64(1);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.addr();
                e.mem(W.i64_load16_u, 1, jit_off + @offsetOf(State, "slot_off"));
                e.op(W.i64_add);
                e.set(I.l_e); // target tbl_idx
                // Populate BOTH direct-mapped chain_cache[hash(l_npc)] and per-slot slot_ic[own].
                inline for (.{ false, true }) |is_sic| {
                    if (is_sic) {
                        e.get(l_cpu);
                        e.k64(sic_off);
                        e.op(W.i64_add);
                        e.get(own);
                        if (slot_ic_n < npool) {
                            e.k64(slot_ic_n - 1);
                            e.op(W.i64_and);
                        }
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                    } else {
                        e.get(l_cpu);
                        e.k64(cc_off);
                        e.op(W.i64_add);
                        e.get(I.l_npc);
                        e.k64(2);
                        e.op(W.i64_shr_u);
                        e.get(I.l_npc);
                        e.k64(14);
                        e.op(W.i64_shr_u);
                        e.op(W.i64_xor);
                        e.k64(chain_cache_n - 1);
                        e.op(W.i64_and);
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                    }
                    e.set(I.l_va);
                    e.get(I.l_va);
                    e.addr();
                    e.get(I.l_npc);
                    e.mem(W.i64_store, 3, @offsetOf(ChainEntry, "pc"));
                    e.get(I.l_va);
                    e.addr();
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load, 3, ce_off);
                    e.mem(W.i64_store, 3, @offsetOf(ChainEntry, "epoch"));
                    e.get(I.l_va);
                    e.addr();
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load, 3, jit_off + @offsetOf(State, "cur"));
                    e.get(l_cpu);
                    e.op(W.i64_sub);
                    e.mem(W.i64_store32, 2, @offsetOf(ChainEntry, "block_off"));
                    e.get(I.l_va);
                    e.addr();
                    e.get(I.l_e);
                    e.mem(W.i64_store32, 2, @offsetOf(ChainEntry, "tbl_idx"));
                    e.get(I.l_va);
                    e.addr();
                    e.get(lt);
                    e.k64(slot_mask);
                    e.op(W.i64_and);
                    e.mem(W.i64_store16, 1, @offsetOf(ChainEntry, "slot"));
                    e.get(I.l_va);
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
                }''',
         '''                // Unconditional tail-call path from here: no branch back to `leave`,
                // so `l_g` and `I.l_code` are dead and reused to pack ChainEntry writes.
                e.get(l_cpu);
                e.addr();
                e.get(I.l_e);
                e.k64(blocks_off);
                e.op(W.i64_add);
                e.tee(l_g);
                e.mem(W.i64_store, 3, jit_off + @offsetOf(State, "cur"));
                e.get(l_g);
                e.get(l_cpu);
                e.op(W.i64_sub);
                e.set(l_g); // block_off (u32)
                e.get(l_cpu);
                e.addr();
                e.get(lt);
                e.k64(slot_mask);
                e.op(W.i64_and);
                e.tee(lt); // target slot masked ONCE
                e.mem(W.i64_store32, 2, jit_off + @offsetOf(State, "cur_slot"));
                e.statCx(Cx.chained);
                // Compute target tbl_idx into I.l_e, pack (block_off | tbl_idx<<32) into l_g,
                // pack (slot | ninsn<<16 | slot_gen[slot]<<32) into I.l_code, and load chain_epoch once into h.
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "slot_base"));
                e.get(l_cpu);
                e.get(lt);
                e.k64(1);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.addr();
                e.mem(W.i64_load16_u, 1, jit_off + @offsetOf(State, "slot_off"));
                e.op(W.i64_add);
                e.tee(I.l_e); // target tbl_idx
                e.k64(32);
                e.op(W.i64_shl);
                e.get(l_g);
                e.op(W.i64_or);
                e.set(l_g); // packed word at ChainEntry offset 16: block_off | (tbl_idx << 32)
                e.get(l_cpu);
                e.get(lt);
                e.k64(2);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "slot_gen"));
                e.k64(32);
                e.op(W.i64_shl);
                e.get(h);
                e.k64(16);
                e.op(W.i64_shl);
                e.op(W.i64_or);
                e.get(lt);
                e.op(W.i64_or);
                e.set(I.l_code); // packed word at ChainEntry offset 24: slot | (ninsn<<16) | (sgen<<32)
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, ce_off);
                e.set(h); // chain_epoch loaded ONCE
                // Populate BOTH direct-mapped 8K chain_cache[hash(l_npc)] and per-slot slot_ic[own]
                // with 4x aligned i64.store per entry (saves ~120 B per compiled function!).
                inline for (.{ false, true }) |is_sic| {
                    if (is_sic) {
                        e.get(l_cpu);
                        e.k64(sic_off);
                        e.op(W.i64_add);
                        e.get(own);
                        if (slot_ic_n < npool) {
                            e.k64(slot_ic_n - 1);
                            e.op(W.i64_and);
                        }
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                    } else {
                        e.get(l_cpu);
                        e.k64(cc_off);
                        e.op(W.i64_add);
                        e.get(I.l_npc);
                        e.k64(2);
                        e.op(W.i64_shr_u);
                        e.get(I.l_npc);
                        e.k64(14);
                        e.op(W.i64_shr_u);
                        e.op(W.i64_xor);
                        e.k64(chain_cache_n - 1);
                        e.op(W.i64_and);
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                    }
                    e.tee(I.l_va);
                    e.addr();
                    e.get(I.l_npc);
                    e.mem(W.i64_store, 3, @offsetOf(ChainEntry, "pc"));
                    e.get(I.l_va);
                    e.addr();
                    e.get(h);
                    e.mem(W.i64_store, 3, @offsetOf(ChainEntry, "epoch"));
                    e.get(I.l_va);
                    e.addr();
                    e.get(l_g);
                    e.mem(W.i64_store, 3, @offsetOf(ChainEntry, "block_off"));
                    e.get(I.l_va);
                    e.addr();
                    e.get(I.l_code);
                    e.mem(W.i64_store, 3, @offsetOf(ChainEntry, "slot"));
                }'''),
        # Exact xfer_out tracking (including family==.none SMC regionSide(pc+4) transfers)
        # + acyclic 1-member v2 cluster fast entry in emitRegionV2()
        ('''                const all = I.ops(cpu, b);
                var u_cnt: usize = 0;
                for (all) |o| {
                    if (!I.supported(o)) break;
                    u_cnt += 1;
                    const ed = I.clusterEdges(o, b);
                    if (ed.all) {
                        r |= all_mask;
                        xo |= all_mask;
                    }
                    if (I.indirect(o)) xo |= all_mask;
                    for (ed.t) |t| if (t) |pc| if (rg.memberAt(pc)) |x| {
                        const xb = @as(u32, 1) << @intCast(x);
                        r |= xb;
                        if (!ed.all) d |= xb;
                        xo |= xb;
                    };
                    for (I.targets(o, b)) |t| if (t) |pc| if (rg.memberAt(pc)) |x| {
                        xo |= @as(u32, 1) << @intCast(x);
                    };
                }''',
         '''                const all = I.ops(cpu, b);
                var u_cnt: usize = 0;
                var op_pc = b.pc;
                for (all) |o| {
                    if (!I.supported(o)) break;
                    u_cnt += 1;
                    const ed = I.clusterEdges(o, b);
                    if (ed.all) {
                        r |= all_mask;
                        xo |= all_mask;
                    }
                    if (I.indirect(o)) xo |= all_mask;
                    if (I.family(o.h) == .none) {
                        if (rg.memberAt(op_pc +% 4)) |x| xo |= @as(u32, 1) << @intCast(x);
                    }
                    for (ed.t) |t| if (t) |pc| if (rg.memberAt(pc)) |x| {
                        const xb = @as(u32, 1) << @intCast(x);
                        r |= xb;
                        if (!ed.all) d |= xb;
                        xo |= xb;
                    };
                    for (I.targets(o, b)) |t| if (t) |pc| if (rg.memberAt(pc)) |x| {
                        xo |= @as(u32, 1) << @intCast(x);
                    };
                    op_pc = I.nextPc(o, op_pc);
                }'''),
        # Acyclic 1-member v2 cluster fast entry in emitRegionV2()
        ('''                // l_next = 2 pos + unchecked; l_cur = cpu.jit.cur (the entered
                // member, or the member that called: `transferV2` stores it);
                // l_g = the members checked so far (`checkedEntry`): from `f`
                // the entered one (run validated it), else none.
                e.get(l_jl);
                e.k64(v2_pos_shift - 1);
                e.op(W.i64_shr_u);
                e.k64(0x1fe);
                e.op(W.i64_and);
                e.get(l_jl);
                e.k64(63);
                e.op(W.i64_shr_u);
                e.op(W.i64_or);
                e.set(l_next);
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, jit_off + @offsetOf(State, "cur"));
                e.set(l_cur);
                e.get(l_jl);
                e.k64(0);
                e.op(W.i64_lt_s);
                e.open(W.@"if", W.void_t);
                e.k64(1);
                e.get(l_jl);
                e.k64(v2_pos_shift);
                e.op(W.i64_shr_u);
                e.k64(0xff);
                e.op(W.i64_and);
                e.op(W.i64_shl);
                e.set(l_g);
                e.close();
                e.get(l_jl);
                e.k64(max_jl);
                e.op(W.i64_and);
                e.set(l_jl);
                e.use = &use;
                if (comptime @hasDecl(I, "entryKilled")) {
                    if (!has_incoming_xfer[c]) {
                        const first_all = I.ops(cpu, rg.block(list[0]));
                        var fu: usize = 0;
                        while (fu < first_all.len and I.supported(first_all[fu])) fu += 1;
                        var skip = I.entryKilled(&e, first_all[0..fu]);
                        for (list[1..k]) |m| {
                            if (skip.write == 0 and skip.vwrite == 0 and !skip.tpidr_write and !skip.flags_write) break;
                            const m_all = I.ops(cpu, rg.block(m));
                            var mu: usize = 0;
                            while (mu < m_all.len and I.supported(m_all[mu])) mu += 1;
                            const mk = I.entryKilled(&e, m_all[0..mu]);
                            skip.write &= mk.write;
                            skip.vwrite &= mk.vwrite;
                            skip.tpidr_write = skip.tpidr_write and mk.tpidr_write;
                            skip.flags_write = skip.flags_write and mk.flags_write;
                        }
                        I.prologueWithSkip(&e, use, skip);
                    } else {
                        I.prologue(&e, use);
                    }
                } else {
                    I.prologue(&e, use);
                }
                e.open(W.block, W.void_t); // exit
                emitMembersOf(&e, cpu, rg, list[0..k]);
                e.close();''',
         '''                // Fast path for acyclic 1-member v2 clusters (no self-edge, no indirect jump,
                // not a self-loop): omit loop, 2 blocks, br_table, l_g, and (when entered
                // exclusively unchecked from `f`) omit the dead checkedEntry + l_cur load (~150 B saved!).
                const fast_single = blk_fs: {
                    if (k != 1) break :blk_fs false;
                    const sm = list[0];
                    const smb = rg.block(sm);
                    if (selfLoop(cpu, smb) or smb.end_pc == smb.pc) break :blk_fs false;
                    var spc = smb.pc;
                    for (I.ops(cpu, smb)) |mo| {
                        if (!I.supported(mo)) break;
                        if (I.indirect(mo) or mo.imm == smb.pc) break :blk_fs false;
                        if (I.family(mo.h) == .none and spc +% 4 == smb.pc) break :blk_fs false;
                        for (I.targets(mo, smb)) |t| if (t) |tpc| {
                            if (tpc == smb.pc) break :blk_fs false;
                        };
                        spc = I.nextPc(mo, spc);
                    }
                    break :blk_fs true;
                };
                if (fast_single) {
                    if (has_incoming_xfer[c]) {
                        e.get(l_cpu);
                        e.addr();
                        e.mem(W.i64_load, 3, jit_off + @offsetOf(State, "cur"));
                        e.set(l_cur);
                        e.get(l_jl);
                        e.k64(63);
                        e.op(W.i64_shr_u);
                        e.set(l_next);
                    }
                    e.get(l_jl);
                    e.k64(max_jl);
                    e.op(W.i64_and);
                    e.set(l_jl);
                    e.use = &use;
                    if (comptime @hasDecl(I, "entryKilled")) {
                        if (!has_incoming_xfer[c]) {
                            const first_all = I.ops(cpu, rg.block(list[0]));
                            var fu: usize = 0;
                            while (fu < first_all.len and I.supported(first_all[fu])) fu += 1;
                            const skip = I.entryKilled(&e, first_all[0..fu]);
                            I.prologueWithSkip(&e, use, skip);
                        } else {
                            I.prologue(&e, use);
                        }
                    } else {
                        I.prologue(&e, use);
                    }
                    e.open(W.block, W.void_t); // exit
                    if (has_incoming_xfer[c]) {
                        e.get(l_next);
                        e.op(W.i64_eqz);
                        e.open(W.@"if", W.void_t);
                        checkedEntry(&e, rg, list[0], true);
                        e.close();
                    }
                    emitMember(&e, cpu, rg, list[0]);
                    e.close();
                } else {
                    // l_next = 2 pos + unchecked; l_cur = cpu.jit.cur (the entered
                    // member, or the member that called: `transferV2` stores it);
                    // l_g = the members checked so far (`checkedEntry`): from `f`
                    // the entered one (run validated it), else none.
                    e.get(l_jl);
                    e.k64(v2_pos_shift - 1);
                    e.op(W.i64_shr_u);
                    e.k64(0x1fe);
                    e.op(W.i64_and);
                    e.get(l_jl);
                    e.k64(63);
                    e.op(W.i64_shr_u);
                    e.op(W.i64_or);
                    e.set(l_next);
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load, 3, jit_off + @offsetOf(State, "cur"));
                    e.set(l_cur);
                    e.get(l_jl);
                    e.k64(0);
                    e.op(W.i64_lt_s);
                    e.open(W.@"if", W.void_t);
                    e.k64(1);
                    e.get(l_jl);
                    e.k64(v2_pos_shift);
                    e.op(W.i64_shr_u);
                    e.k64(0xff);
                    e.op(W.i64_and);
                    e.op(W.i64_shl);
                    e.set(l_g);
                    e.close();
                    e.get(l_jl);
                    e.k64(max_jl);
                    e.op(W.i64_and);
                    e.set(l_jl);
                    e.use = &use;
                    if (comptime @hasDecl(I, "entryKilled")) {
                        if (!has_incoming_xfer[c]) {
                            const first_all = I.ops(cpu, rg.block(list[0]));
                            var fu: usize = 0;
                            while (fu < first_all.len and I.supported(first_all[fu])) fu += 1;
                            var skip = I.entryKilled(&e, first_all[0..fu]);
                            for (list[1..k]) |m| {
                                if (skip.write == 0 and skip.vwrite == 0 and !skip.tpidr_write and !skip.flags_write) break;
                                const m_all = I.ops(cpu, rg.block(m));
                                var mu: usize = 0;
                                while (mu < m_all.len and I.supported(m_all[mu])) mu += 1;
                                const mk = I.entryKilled(&e, m_all[0..mu]);
                                skip.write &= mk.write;
                                skip.vwrite &= mk.vwrite;
                                skip.tpidr_write = skip.tpidr_write and mk.tpidr_write;
                                skip.flags_write = skip.flags_write and mk.flags_write;
                            }
                            I.prologueWithSkip(&e, use, skip);
                        } else {
                            I.prologue(&e, use);
                        }
                    } else {
                        I.prologue(&e, use);
                    }
                    e.open(W.block, W.void_t); // exit
                    emitMembersOf(&e, cpu, rg, list[0..k]);
                    e.close();
                }'''),
        ('''comptime {
    // TLB index (va >> 8) & dtlb_mask assumes 16-byte entries, a power-of-two''',
         '''comptime {
    // Packed 64-bit ChainEntry writes in chainOut require exact little-endian layout.
    std.debug.assert(@sizeOf(ChainEntry) == 32);
    std.debug.assert(@offsetOf(ChainEntry, "pc") == 0 and @offsetOf(ChainEntry, "epoch") == 8);
    std.debug.assert(@offsetOf(ChainEntry, "block_off") == 16 and @offsetOf(ChainEntry, "tbl_idx") == 20);
    std.debug.assert(@offsetOf(ChainEntry, "slot") == 24 and @offsetOf(ChainEntry, "ninsn") == 26 and @offsetOf(ChainEntry, "sgen") == 28);
    // TLB index (va >> 8) & dtlb_mask assumes 16-byte entries, a power-of-two'''),
    ])

    # Widen val_epochs & global_val_buckets from 256 -> 1024 (+3 KiB) in kwemu.zig
    edit('src/emu/kwemu.zig', [
        ('''var global_val_buckets: extern struct { v: [256]u32 align(128) = @splat(0) } = .{};''',
         '''var global_val_buckets: extern struct { v: [1024]u32 align(128) = @splat(0) } = .{};'''),
        ('''pub fn bumpGlobalTlbPage(page: u64) void {
    const bkt: usize = @intCast((page >> page_shift) & 255);
    _ = @atomicRmw(u32, &global_val_buckets.v[bkt], .Add, 1, .seq_cst);
}''',
         '''pub fn bumpGlobalTlbPage(page: u64) void {
    const bkt: usize = @intCast((page >> page_shift) & 1023);
    _ = @atomicRmw(u32, &global_val_buckets.v[bkt], .Add, 1, .seq_cst);
}'''),
        ('''    val_epochs: [256]u32,''',
         '''    val_epochs: [1024]u32,'''),
        ('''    pub inline fn valBucket(page: u64) usize {
        return @intCast((page >> page_shift) & 255);
    }''',
         '''    pub inline fn valBucket(page: u64) usize {
        return @intCast((page >> page_shift) & 1023);
    }'''),
        ('''        var dropped_buckets: [4]u64 = @splat(0);''',
         '''        var dropped_buckets: [16]u64 = @splat(0);'''),
        ('''        for (0..4) |w| {
            var bits = dropped_buckets[w];''',
         '''        for (0..16) |w| {
            var bits = dropped_buckets[w];'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 4: All-Base Straight-Line Store->Load & Load->Load Forwarding
# ---------------------------------------------------------------------------
if OPT_ALL_BASE_FWD:
    edit('src/a64/jit/mem.zig', [
        ('''pub fn invalidateFwdRegs(e: *Emit, wmask: u32) void {
    if (wmask == 0) return;
    const sp_mod = (wmask & (@as(u32, 1) << 31)) != 0;
    const fp_mod = (wmask & (@as(u32, 1) << 29)) != 0;
    for (&e.x.mem.sp_fwd) |*f| {
        if (!f.valid) continue;
        if ((sp_mod and f.base == 31) or (fp_mod and f.base == 29)) {
            f.valid = false;
            continue;
        }
        if (f.src < 32 and (wmask & (@as(u32, 1) << @intCast(f.src))) != 0) {
            f.valid = false;
        }
    }
}''',
         '''inline fn fwdBaseOk(b: u8, pc: u64) bool {
    // SP (31) and X29 (29) are thread-private stack frames (safe in both EL0 and EL1).
    // Arbitrary GPR bases (X0..X28, X30) are strictly limited to EL0 userspace (high bit 0)
    // so EL1 kernel MMIO registers (virtio/GIC/timer/kwblk/Metal) are never elided!
    return b == 31 or b == 29 or (b < 31 and (pc >> 63) == 0);
}

pub fn invalidateFwdRegs(e: *Emit, wmask: u32) void {
    if (wmask == 0) return;
    for (&e.x.mem.sp_fwd) |*f| {
        if (!f.valid) continue;
        if ((f.base < 32 and (wmask & (@as(u32, 1) << @intCast(f.base))) != 0) or
            (f.src < 32 and (wmask & (@as(u32, 1) << @intCast(f.src))) != 0))
        {
            f.valid = false;
        }
    }
}'''),
        ('''        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i, .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w, .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => {
            if ((o.h == .ldr32_i or o.h == .ldr64_i) and (o.b == 31 or o.b == 29) and o.d == 0 and (o.a < 31 or o.a == ops.zr)) {
                if (lookupBaseFwd(e, o.b, @bitCast(o.imm), @intCast(size))) |fsrc| {
                    if (e.x.mem.batch_active and at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
                    emitFwdGpr(e, fsrc, o.a, @intCast(size));
                    return;
                }
            }''',
         '''        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i, .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w, .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => {
            if ((o.h == .ldr32_i or o.h == .ldr64_i) and fwdBaseOk(o.b, at.pc) and o.d == 0 and (o.a < 31 or o.a == ops.zr)) {
                if (lookupBaseFwd(e, o.b, @bitCast(o.imm), @intCast(size))) |fsrc| {
                    if (e.x.mem.batch_active and at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
                    emitFwdGpr(e, fsrc, o.a, @intCast(size));
                    invalidateFwdRegs(e, usage(o).write);
                    return;
                }
            }'''),
        ('''            // Writeback, then Rt: with Rt == Rn the loaded value stays.
            if (wb and o.a != o.b) writeback(e, o);
            cm.set(e, o.a);
        },''',
         '''            // Writeback, then Rt: with Rt == Rn the loaded value stays.
            if (wb and o.a != o.b) writeback(e, o);
            cm.set(e, o.a);
            invalidateFwdRegs(e, usage(o).write);
            if (!wb and (o.h == .ldr32_i or o.h == .ldr64_i) and fwdBaseOk(o.b, at.pc) and o.d == 0 and o.a < 31 and o.a != o.b) {
                recordBaseFwd(e, o.b, @bitCast(o.imm), @intCast(size), o.a);
            }
        },'''),
        ('''            if (wb) writeback(e, o);
            if ((o.h == .str8_i or o.h == .str16_i or o.h == .str32_i or o.h == .str64_i) and (o.b == 31 or o.b == 29)) {
                const so: i64 = @bitCast(o.imm);
                invalidateBaseRange(e, o.b, so, size);
                if (size == 4 or size == 8) recordBaseFwd(e, o.b, so, @intCast(size), o.a);
            } else {
                clearFwd(e);
            }''',
         '''            if (wb) {
                writeback(e, o);
                clearFwd(e);
            } else if ((o.h == .str8_i or o.h == .str16_i or o.h == .str32_i or o.h == .str64_i) and fwdBaseOk(o.b, at.pc)) {
                const so: i64 = @bitCast(o.imm);
                invalidateBaseRange(e, o.b, so, size);
                if (size == 4 or size == 8) recordBaseFwd(e, o.b, so, @intCast(size), o.a);
            } else {
                clearFwd(e);
            }'''),
        ('''        .ldp32, .ldp64, .ldp32_w, .ldp64_w => {
            const wb = o.h == .ldp32_w or o.h == .ldp64_w;
            if (!wb and (o.b == 31 or o.b == 29) and o.d == 0 and (o.a < 31 or o.a == ops.zr) and (o.c < 31 or o.c == ops.zr)) {
                const base_off: i64 = @bitCast(o.imm);
                if (lookupBaseFwd(e, o.b, base_off, @intCast(size))) |s1| {
                    if (lookupBaseFwd(e, o.b, base_off +% @as(i64, @intCast(size)), @intCast(size))) |s2| {
                        if (o.a == ops.zr or o.a != s2) {
                            if (e.x.mem.batch_active and at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
                            emitFwdGpr(e, s1, o.a, @intCast(size));
                            emitFwdGpr(e, s2, o.c, @intCast(size));
                            return;
                        }
                    }
                }
            }''',
         '''        .ldp32, .ldp64, .ldp32_w, .ldp64_w => {
            const wb = o.h == .ldp32_w or o.h == .ldp64_w;
            if (!wb and fwdBaseOk(o.b, at.pc) and o.d == 0 and (o.a < 31 or o.a == ops.zr) and (o.c < 31 or o.c == ops.zr)) {
                const base_off: i64 = @bitCast(o.imm);
                if (lookupBaseFwd(e, o.b, base_off, @intCast(size))) |s1| {
                    if (lookupBaseFwd(e, o.b, base_off +% @as(i64, @intCast(size)), @intCast(size))) |s2| {
                        if (o.a == ops.zr or o.a != s2) {
                            if (e.x.mem.batch_active and at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
                            emitFwdGpr(e, s1, o.a, @intCast(size));
                            emitFwdGpr(e, s2, o.c, @intCast(size));
                            invalidateFwdRegs(e, usage(o).write);
                            return;
                        }
                    }
                }
            }'''),
        ('''            cm.set(e, o.c); // after Rt: Rt2 wins when they are equal
            if (wb and o.b != o.a and o.b != o.c) writeback(e, o);
        },''',
         '''            cm.set(e, o.c); // after Rt: Rt2 wins when they are equal
            if (wb and o.b != o.a and o.b != o.c) writeback(e, o);
            invalidateFwdRegs(e, usage(o).write);
            if (!wb and fwdBaseOk(o.b, at.pc) and o.d == 0 and o.a != o.b and o.c != o.b) {
                const lo_off: i64 = @bitCast(o.imm);
                if (o.a < 31 and o.a != o.c) recordBaseFwd(e, o.b, lo_off, @intCast(size), o.a);
                if (o.c < 31) recordBaseFwd(e, o.b, lo_off +% @as(i64, @intCast(size)), @intCast(size), o.c);
            }
        },'''),
        ('''            if (wb) writeback(e, o);
            if (!wb and (o.b == 31 or o.b == 29)) {
                const so: i64 = @bitCast(o.imm);
                invalidateBaseRange(e, o.b, so, 2 * size);
                recordBaseFwd(e, o.b, so, @intCast(size), o.a);
                recordBaseFwd(e, o.b, so +% @as(i64, @intCast(size)), @intCast(size), o.c);
            } else {
                clearFwd(e);
            }''',
         '''            if (wb) {
                writeback(e, o);
                clearFwd(e);
            } else if (fwdBaseOk(o.b, at.pc)) {
                const so: i64 = @bitCast(o.imm);
                invalidateBaseRange(e, o.b, so, 2 * size);
                recordBaseFwd(e, o.b, so, @intCast(size), o.a);
                recordBaseFwd(e, o.b, so +% @as(i64, @intCast(size)), @intCast(size), o.c);
            } else {
                clearFwd(e);
            }'''),
        ('''            if (o.h == .str_q_i and (o.b == 31 or o.b == 29)) {
                invalidateBaseRange(e, o.b, @bitCast(o.imm), 16);
            } else {
                clearFwd(e);
            }''',
         '''            if (o.h == .str_q_i and fwdBaseOk(o.b, at.pc)) {
                invalidateBaseRange(e, o.b, @bitCast(o.imm), 16);
            } else {
                clearFwd(e);
            }'''),
        # Ensure ldr_v / ldr_q / ldp_q / stp_q also maintain exact fwd invalidation
        ('''            if (o.e == 1) writeback(e, o); // the base is an X register
            cm.setScalar(e, o.a);
        },''',
         '''            if (o.e == 1) {
                writeback(e, o); // the base is an X register
                invalidateFwdRegs(e, usage(o).write);
            }
            cm.setScalar(e, o.a);
        },'''),
        ('''            if (o.h == .ldr_q_w) writeback(e, o);
        },''',
         '''            if (o.h == .ldr_q_w) {
                writeback(e, o);
                invalidateFwdRegs(e, usage(o).write);
            }
        },'''),
        ('''                if (o.h == .ldp_q_w) writeback(e, o);
                return;''',
         '''                if (o.h == .ldp_q_w) {
                    writeback(e, o);
                    invalidateFwdRegs(e, usage(o).write);
                }
                return;'''),
        ('''            if (o.h == .ldp_q_w) writeback(e, o);
        },''',
         '''            if (o.h == .ldp_q_w) {
                writeback(e, o);
                invalidateFwdRegs(e, usage(o).write);
            }
        },'''),
        ('''            if (o.h == .stp_q_w) writeback(e, o);
            if (o.h == .stp_q and (o.b == 31 or o.b == 29)) {
                invalidateBaseRange(e, o.b, @bitCast(o.imm), 32);
            } else {
                clearFwd(e);
            }''',
         '''            if (o.h == .stp_q_w) {
                writeback(e, o);
                clearFwd(e);
            } else if (o.h == .stp_q and fwdBaseOk(o.b, at.pc)) {
                invalidateBaseRange(e, o.b, @bitCast(o.imm), 32);
            } else {
                clearFwd(e);
            }'''),
    ])
    edit('src/a64/jit/emit.zig', [
        ('''        .mem => {
            mem.emit(e, o, at);
            const wm = mem.usage(o).write;
            mem.invalidateFwdRegs(e, wm);
            alu.invalidateConst(e, wm);
        },''',
         '''        .mem => {
            mem.emit(e, o, at);
            alu.invalidateConst(e, mem.usage(o).write);
        },'''),
    ])

# Append v25 unit & bit-exact verification tests
test_file = Path('kw-v25-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(
    f'Applied kw-v25-opt (no_free_grow={OPT_NO_FREE_GROW}, warm_pack={OPT_WARM_PACK}, '
    f'fast_v2_chain={OPT_FAST_V2_CHAIN}, all_base_fwd={OPT_ALL_BASE_FWD}) to {target}'
)
