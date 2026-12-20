# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v6 ARM64 JIT optimizations layered cleanly on top of kw-v5-opt:
1. Region-Wide Cross-Loop & Cross-Member D-TLB Promotion (l_rvpn/l_radd and
   l_wvpn/l_wadd initialized to ~0 once in prologue & preserved across self-loops
   and intra-region edges, invalidated on generic() calls).
2. Per-Slot Direct Monomorphic Inline Cache (slot_ic[npool]) in chainOut
   backed by the 4096-entry polymorphic chain_cache, enabled for BOTH closed
   and open modules with exact open-module growth accounting and O(1) chain_epoch
   invalidation.
3. Inline Vector FP16 (FEAT_ASIMDHP: FADD/FSUB/FMUL/FDIV .4H/.8H, plus ARMv8.0
   baseline FCVTL/FCVTL2 .4H->.4S and FCVTN/FCVTN2 .4S->.4H) via Wasm f32x4 SIMD.
4. Tier-2 Hot-Region Capacity: keep fast 16-member Tier-1 initial compiles while
   allowing grown hot regions to expand up to 32 members and 48 KiB emit budget.
5. Inline WebKit/JSC & libobjc ARMv8.3-A opcodes: LDAPR/LDAPRB/LDAPRH (FEAT_LRCPC)
   in atomic.zig and FJCVTZS (FEAT_JSCVT) in generic.zig.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v5-opt.py', str(target)], check=True)

OPT_DTLB_REGION = os.environ.get('KW_V6_DTLB_REGION', '1') == '1'
OPT_IC = os.environ.get('KW_V6_IC', '1') == '1'
OPT_VEC_FP16 = os.environ.get('KW_V6_VEC_FP16', '1') == '1'
OPT_TIER2 = os.environ.get('KW_V6_TIER2', '1') == '1'
OPT_JSC = os.environ.get('KW_V6_JSC', '1') == '1'

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# ---------------------------------------------------------------------------
# 1. Region-Wide Cross-Loop & Cross-Member D-TLB Promotion
# ---------------------------------------------------------------------------
if OPT_DTLB_REGION:
    edit('src/a64/jit/mem.zig', [
        ('''fn tlbFast(e: *Emit, at: At, write: bool, size: u64) void {
    const tlb_off: u64 = if (write) jc.tlb_w_off else jc.tlb_r_off;
    const lv = if (write) l_wvpn else l_rvpn;
    const la = if (write) l_wadd else l_radd;
    const valid = if (write) e.x.mem.w_valid else e.x.mem.r_valid;
    const last_k = if (write) e.x.mem.last_w else e.x.mem.last_r;
    const more = @as(i32, @intCast(at.k)) < last_k;''',
         '''pub fn initModule(e: *Emit) void {
    e.k64(~@as(u64, 0));
    e.set(l_rvpn);
    e.k64(~@as(u64, 0));
    e.set(l_wvpn);
}

fn tlbFast(e: *Emit, at: At, write: bool, size: u64) void {
    const tlb_off: u64 = if (write) jc.tlb_w_off else jc.tlb_r_off;
    const lv = if (write) l_wvpn else l_rvpn;
    const la = if (write) l_wadd else l_radd;
    // In a region or self-loop, prologue/reload initializes l_rvpn/l_wvpn to ~0
    // (which never matches any 52-bit va>>12), so the cached translation persists
    // across self-loop iterations and intra-region member transfers.
    const persist = e.rg != null or at.self_loop;
    const valid = persist or (if (write) e.x.mem.w_valid else e.x.mem.r_valid);
    const last_k = if (write) e.x.mem.last_w else e.x.mem.last_r;
    const more = persist or @as(i32, @intCast(at.k)) < last_k;'''),
    ])
    edit('src/a64/jit/emit.zig', [
        ('''    // regs.nzcv is the low half of its slot (fpcr the high half).
    if (use.flags_read or use.flags_write) load(e, W.i64_load32_u, 2, O.nzcv_slot, cm.l_nzcv);
}''',
         '''    // regs.nzcv is the low half of its slot (fpcr the high half).
    if (use.flags_read or use.flags_write) load(e, W.i64_load32_u, 2, O.nzcv_slot, cm.l_nzcv);
    mem.initModule(e);
}'''),
    ])

# ---------------------------------------------------------------------------
# 2. Per-Slot Direct Monomorphic Inline Cache (slot_ic[npool]) + Open-Module
#    chain_cache Fast Path in jitcore.zig
# ---------------------------------------------------------------------------
if OPT_IC:
    edit('src/emu/jitcore.zig', [
        ('''    /// Direct-mapped fast indirect-branch/chain cache (4096 x 32 B = 128 KiB).
    chain_cache: [chain_cache_n]ChainEntry,''',
         '''    /// Direct-mapped fast indirect-branch/chain cache (4096 x 32 B = 128 KiB).
    chain_cache: [chain_cache_n]ChainEntry,
    /// Per-slot direct monomorphic inline cache (1024 x 32 B = 32 KiB, indexed by cur_slot).
    slot_ic: [npool]ChainEntry,'''),
        ('''                const cc_off = jit_off + @offsetOf(State, "chain_cache");
                const ce_off = jit_off + @offsetOf(State, "chain_epoch");
                e.open(W.block, W.void_t); // leave: return to run
                if (e.closed) {
                    // Direct-mapped chain_cache fast path for closed modules:
                    // skips tlb_x, 2-way blocks probe, Block.jx.st, slot_base, and slot_off.
                    e.get(l_cpu);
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
                    e.mem(W.i64_load, 3, cc_off + @offsetOf(ChainEntry, "pc"));
                    e.get(I.l_npc);
                    e.op(W.i64_eq);
                    e.open(W.@"if", W.void_t);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load, 3, cc_off + @offsetOf(ChainEntry, "epoch"));
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load, 3, ce_off);
                    e.op(W.i64_eq);
                    e.open(W.@"if", W.void_t);
                    // Cache HIT: check budget + poll, charge, update cur & cur_slot, tail-call directly.
                    e.get(l_jl);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load16_u, 1, cc_off + @offsetOf(ChainEntry, "ninsn"));
                    e.tee(l_cur);
                    e.op(W.i64_lt_u);
                    e.op(W.br_if);
                    e.uleb(2); // leave
                    I.poll(e);
                    e.op(W.br_if);
                    e.uleb(2); // leave
                    e.get(l_jl);
                    e.get(l_cur);
                    e.op(W.i64_sub);
                    e.set(l_jl);
                    e.get(l_cpu);
                    e.addr();
                    e.get(l_cpu);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, cc_off + @offsetOf(ChainEntry, "block_off"));
                    e.op(W.i64_add);
                    e.mem(W.i64_store, 3, jit_off + @offsetOf(State, "cur"));
                    e.get(l_cpu);
                    e.addr();
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load16_u, 1, cc_off + @offsetOf(ChainEntry, "slot"));
                    e.mem(W.i64_store32, 2, jit_off + @offsetOf(State, "cur_slot"));
                    e.statCx(Cx.chained);
                    e.get(l_x);
                    e.get(l_cpu);
                    e.get(l_irq);
                    e.get(l_jl);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, cc_off + @offsetOf(ChainEntry, "tbl_idx"));
                    if (e.mem32) e.op(W.i32_wrap);
                    e.op(0x13); // return_call_indirect
                    e.uleb(0); // type 0
                    e.uleb(0); // table 0
                    e.close(); // if epoch match
                    e.close(); // if pc match
                }
                e.open(W.block, W.void_t); // hit: l_e + blocks_off is the block''',
         '''                const cc_off = jit_off + @offsetOf(State, "chain_cache");
                const sic_off = jit_off + @offsetOf(State, "slot_ic");
                const ce_off = jit_off + @offsetOf(State, "chain_epoch");
                const own = l_next;
                const h = l_cur;
                e.open(W.block, W.void_t); // leave: return to run
                // Load caller's pool slot once into `own` for slot_ic and open-module growth.
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "cur_slot"));
                e.set(own);
                // Fast IC path for BOTH closed and open modules:
                // Stage 1: per-slot direct monomorphic IC (slot_ic[own], 0 hash math, 32 KiB).
                // Stage 2: direct-mapped polymorphic chain_cache[hash(l_npc)] (128 KiB).
                e.open(W.block, W.void_t); // ic_miss
                e.open(W.block, W.void_t); // ic_hit (I.l_va = &ChainEntry)
                // Stage 1: I.l_va = cpu + sic_off + (own << 5)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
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
                e.close();
                e.op(W.br);
                e.uleb(1); // ic_miss
                e.close(); // ic_hit: I.l_va points to the live matching ChainEntry
                if (!e.closed) {
                    // Open-module exit growth check using ChainEntry.slot and ChainEntry.block_off.
                    const bhits_off = @offsetOf(Block, "jx") + @offsetOf(BlockState, "hits");
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load16_u, 1, @offsetOf(ChainEntry, "slot"));
                    e.get(own);
                    e.op(W.i64_ne);
                    e.open(W.@"if", W.void_t);
                    e.get(l_cpu);
                    e.get(own);
                    e.k64(3);
                    e.op(W.i64_shl);
                    e.op(W.i64_add);
                    e.addr();
                    e.mem(W.i64_load, 3, jit_off + @offsetOf(State, "page"));
                    e.k64(page_closed);
                    e.op(W.i64_and);
                    e.op(W.i64_eqz);
                    e.open(W.@"if", W.void_t);
                    e.get(l_cpu);
                    e.get(I.l_va);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, @offsetOf(ChainEntry, "block_off"));
                    e.op(W.i64_add);
                    e.tee(I.l_e);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, bhits_off);
                    e.k64(1);
                    e.op(W.i64_add);
                    e.set(h);
                    e.get(h);
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "grow_threshold"));
                    e.get(l_cpu);
                    e.get(own);
                    e.k64(1);
                    e.op(W.i64_shl);
                    e.op(W.i64_add);
                    e.addr();
                    e.mem(W.i64_load16_u, 1, jit_off + @offsetOf(State, "size"));
                    e.k64(10);
                    e.op(W.i64_shr_u);
                    e.set(lt);
                    e.k64(1);
                    e.get(lt);
                    e.get(lt);
                    e.op(W.i64_eqz);
                    e.op(W.select);
                    e.op(W.i64_mul);
                    if (chain_grow_shift != 0) {
                        e.k64(chain_grow_shift);
                        e.op(W.i64_shl);
                    }
                    e.op(W.i64_ge_u);
                    e.op(W.br_if);
                    e.uleb(3); // leave
                    e.get(I.l_e);
                    e.addr();
                    e.get(h);
                    e.mem(W.i64_store32, 2, bhits_off);
                    e.close();
                    e.close();
                }
                // IC HIT: check budget + poll, charge, update cur & cur_slot, tail-call directly.
                e.get(l_jl);
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load16_u, 1, @offsetOf(ChainEntry, "ninsn"));
                e.tee(h);
                e.op(W.i64_lt_u);
                e.op(W.br_if);
                e.uleb(1); // leave
                I.poll(e);
                e.op(W.br_if);
                e.uleb(1); // leave
                e.get(l_jl);
                e.get(h);
                e.op(W.i64_sub);
                e.set(l_jl);
                e.get(l_cpu);
                e.addr();
                e.get(l_cpu);
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load32_u, 2, @offsetOf(ChainEntry, "block_off"));
                e.op(W.i64_add);
                e.mem(W.i64_store, 3, jit_off + @offsetOf(State, "cur"));
                e.get(l_cpu);
                e.addr();
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load16_u, 1, @offsetOf(ChainEntry, "slot"));
                e.mem(W.i64_store32, 2, jit_off + @offsetOf(State, "cur_slot"));
                e.statCx(Cx.chained);
                e.get(l_x);
                e.get(l_cpu);
                e.get(l_irq);
                e.get(l_jl);
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load32_u, 2, @offsetOf(ChainEntry, "tbl_idx"));
                if (e.mem32) e.op(W.i32_wrap);
                e.op(0x13); // return_call_indirect
                e.uleb(0); // type 0
                e.uleb(0); // table 0
                e.close(); // ic_miss
                e.open(W.block, W.void_t); // hit: l_e + blocks_off is the block'''),
        ('''                const own = l_next;
                const h = l_cur;
                if (!e.closed) {
                    // Growth along exits (`noteExit`) for open regions only.
                    const hits_off = blocks_off + @offsetOf(Block, "jx") + @offsetOf(BlockState, "hits");
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "cur_slot"));
                    e.set(own);''',
         '''                if (!e.closed) {
                    // Growth along exits (`noteExit`) for open regions only (`own` already holds cur_slot).
                    const hits_off = blocks_off + @offsetOf(Block, "jx") + @offsetOf(BlockState, "hits");'''),
        ('''                // Compute table index into own = slot_base + slot_off[st & slot_mask]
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
                e.set(own);
                // Populate direct-mapped chain_cache entry on miss
                e.get(l_cpu);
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
                e.set(I.l_va);
                e.get(I.l_va);
                e.addr();
                e.get(I.l_npc);
                e.mem(W.i64_store, 3, cc_off + @offsetOf(ChainEntry, "pc"));
                e.get(I.l_va);
                e.addr();
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, ce_off);
                e.mem(W.i64_store, 3, cc_off + @offsetOf(ChainEntry, "epoch"));
                e.get(I.l_va);
                e.addr();
                e.get(I.l_e);
                e.get(l_cpu);
                e.op(W.i64_sub);
                e.k64(blocks_off);
                e.op(W.i64_add);
                e.mem(W.i64_store32, 2, cc_off + @offsetOf(ChainEntry, "block_off"));
                e.get(I.l_va);
                e.addr();
                e.get(own);
                e.mem(W.i64_store32, 2, cc_off + @offsetOf(ChainEntry, "tbl_idx"));
                e.get(I.l_va);
                e.addr();
                e.get(lt);
                e.k64(slot_mask);
                e.op(W.i64_and);
                e.mem(W.i64_store16, 1, cc_off + @offsetOf(ChainEntry, "slot"));
                e.get(I.l_va);
                e.addr();
                e.get(h);
                e.mem(W.i64_store16, 1, cc_off + @offsetOf(ChainEntry, "ninsn"));
                e.get(l_x);
                e.get(l_cpu);
                e.get(l_irq);
                e.get(l_jl);
                e.get(own);''',
         '''                // Compute table index into I.l_e (preserving `own` = caller's slot for slot_ic[own])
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
                }
                e.get(l_x);
                e.get(l_cpu);
                e.get(l_irq);
                e.get(l_jl);
                e.get(I.l_e);'''),
    ])

# ---------------------------------------------------------------------------
# 3. Inline Vector FP16 (FEAT_ASIMDHP: FADD/FSUB/FMUL/FDIV .4H/.8H + FCVTL/FCVTN .4H<->.4S)
# ---------------------------------------------------------------------------
if OPT_VEC_FP16:
    edit('src/a64/jit/alu.zig', [
        ('        .fp_cvtf, .fp_cvtz, .fp_rint, .fp_cvti, .fp_cvtf2, .fp_cvtl, .fp_cvtn, .fp_across => false,',
         '        .fp_bin16, .fp_cvtf, .fp_cvtz, .fp_rint, .fp_cvti, .fp_cvtf2, .fp_cvtl, .fp_cvtn, .fp_across => false,'),
    ])
    edit('src/a64/jit/vec.zig', [
        ('''    fp_bin,
    /// FADDP (vector): size 2 S, 3 D''',
         '''    fp_bin,
    /// Vector FP16 arithmetic (FEAT_ASIMDHP: FADD/FSUB/FMUL/FDIV .4H/.8H) via f32x4 SIMD.
    fp_bin16,
    /// FADDP (vector): size 2 S, 3 D'''),
        ('const i16x8_narrow_i32x4_s = 0x85;',
         'const i16x8_narrow_i32x4_s = 0x85;\nconst i16x8_narrow_i32x4_u = 0x86;'),
        ('''    if (raw & 0x9f20_0400 == 0x0e20_0400) return threeSame(raw, false);
    if (raw & 0x9f3e_0c00 == 0x0e30_0800) return across(raw);''',
         '''    if (raw & 0x9f20_0400 == 0x0e20_0400) return threeSame(raw, false);
    if (raw & 0x9f60_c400 == 0x0e40_0400) return threeSameFp16(raw);
    if (raw & 0x9f3e_0c00 == 0x0e30_0800) return across(raw);'''),
        ('''/// simd_fp.twoRegMisc's FCVTN, FCVTN2 (D to S) and FCVTL, FCVTL2 (S to D);
/// the half-precision forms, FCVTXN and BFCVTN stay calls (or ILLEGAL).
fn fpCvtNarrowLong(raw: u32) ?V {
    if (bit(raw, 29) or bit(raw, 23) or !bit(raw, 22)) return null;
    var v = regs3(raw, if (bits(raw, 16, 12) == 0b10111) .fp_cvtl else .fp_cvtn);
    v.imm = raw;
    v.size = 3;
    return v;
}''',
         '''/// Vector FP16 three-same (FEAT_ASIMDHP): FADD, FSUB, FMUL, FDIV (.4H, .8H).
fn threeSameFp16(raw: u32) ?V {
    var v = regs3(raw, .fp_bin16);
    v.imm = raw;
    v.size = 1;
    v.feat = .asimdhp;
    const k = (@as(u32, @intFromBool(bit(raw, 29))) << 6) | (@as(u32, @intFromBool(bit(raw, 23))) << 5) | (0b11000 | bits(raw, 13, 11));
    v.code = switch (k) {
        0b0_0_11010 => cm.S.f32x4_add, // FADD
        0b0_1_11010 => cm.S.f32x4_sub, // FSUB
        0b1_0_11011 => cm.S.f32x4_mul, // FMUL
        0b1_0_11111 => cm.S.f32x4_div, // FDIV
        else => return null,
    };
    return v;
}

/// simd_fp.twoRegMisc's FCVTN/FCVTN2 (D->S and S->H) and FCVTL/FCVTL2 (S->D and H->S).
fn fpCvtNarrowLong(raw: u32) ?V {
    if (bit(raw, 29) or bit(raw, 23)) return null;
    var v = regs3(raw, if (bits(raw, 16, 12) == 0b10111) .fp_cvtl else .fp_cvtn);
    v.imm = raw;
    v.size = if (bit(raw, 22)) 3 else 2;
    return v;
}'''),
        ('        .bin, .shlreg, .cmtst, .cmhu64, .pair, .pmull, .fp_bin, .fp_addp, .fp_minmax, .fp_cmp => nm.with(vw(v.d)),',
         '        .bin, .shlreg, .cmtst, .cmhu64, .pair, .pmull, .fp_bin, .fp_bin16, .fp_addp, .fp_minmax, .fp_cmp => nm.with(vw(v.d)),'),
        ('''        .fp_bin, .fp_addp, .fp_mla => {
            if (at.k >= e.x.vec.fp_end and !emitFpRun(e, v, at)) emitFpSingle(e, v, at);
        },''',
         '''        .fp_bin, .fp_addp, .fp_mla => {
            if (at.k >= e.x.vec.fp_end and !emitFpRun(e, v, at)) emitFpSingle(e, v, at);
        },
        .fp_bin16 => emitFpBin16(e, v, at),'''),
        ('        .fp_bin, .fp_addp, .fp_minmax, .fp_mla, .fp_cmp => if (v.m != v.n) cm.storeV(e, v.m),',
         '        .fp_bin, .fp_bin16, .fp_addp, .fp_minmax, .fp_mla, .fp_cmp => if (v.m != v.n) cm.storeV(e, v.m),'),
        ('''/// FCVTL, FCVTL2 (S to D): exact for lanes that are not NaNs (with FZ, not
/// denormals either), in any rounding mode.
fn emitFpCvtl(e: *Emit, v: V, at: At) void {''',
         '''/// Wasm f32x4 SIMD: widen 4 binary16 lanes (low or high 64 bits of v128 register `reg`)
/// to 4 binary32 lanes in `dst`, pushing i32 (1 iff all 4 lanes are normal or +-0.0).
/// Uses scratch locals `t_ext` and `t_norm`.
fn h4ToF32x4(e: *Emit, reg: u8, hi: bool, dst: u32, t_ext: u32, t_norm: u32) void {
    get(e, reg);
    vop(e, if (hi) op_ext[1][3] else op_ext[1][2]); // i32x4.extend_{high,low}_i16x8_u
    e.set(t_ext);
    // dst = abs = x & 0x7fff
    e.get(t_ext);
    k32x4(e, 0x7fff);
    e.vop(v128_and);
    e.set(dst);
    // t_norm = ((abs >> 10) - 1) <u 30  (1 <= exp16 <= 30)
    e.get(dst);
    e.k32(10);
    vop(e, op_shr_u[2]);
    k32x4(e, 1);
    vop(e, op_sub[2]);
    k32x4(e, 30);
    e.vop(cm.S.i32x4_lt_u);
    e.set(t_norm);
    // ok = i32x4.all_true(t_norm | (abs == 0))
    e.get(t_norm);
    e.get(dst);
    k32x4(e, 0);
    vop(e, op_eq[2]);
    e.vop(v128_or);
    e.vop(cm.S.i32x4_all_true);
    // f32x4 = ((x & 0x8000) << 16) | (t_norm & ((abs + (112 << 10)) << 13))
    e.get(t_ext);
    k32x4(e, 0x8000);
    e.vop(v128_and);
    e.k32(16);
    vop(e, op_shl[2]);
    e.get(t_norm);
    e.get(dst);
    k32x4(e, 112 << 10);
    vop(e, op_add[2]);
    e.k32(13);
    vop(e, op_shl[2]);
    e.vop(v128_and);
    e.vop(v128_or);
    e.set(dst);
}

/// Wasm f32x4 SIMD: RNE-round 4 binary32 lanes (in `src`) to 4 u16 lanes stored in
/// low 16 bits of each u32 lane of `dst`, pushing i32 (1 iff all 4 lanes have
/// 113 <= exp32 <= 141 or exact +-0.0). Uses scratch locals `t_abs` and `t_norm`.
fn f32x4ToH4(e: *Emit, src: u32, dst: u32, t_abs: u32, t_norm: u32) void {
    // t_abs = src & 0x7fff_ffff
    e.get(src);
    k32x4(e, 0x7fff_ffff);
    e.vop(v128_and);
    e.set(t_abs);
    // t_norm = ((t_abs >> 23) - 113) <u 29  (113 <= exp32 <= 141)
    e.get(t_abs);
    e.k32(23);
    vop(e, op_shr_u[2]);
    k32x4(e, 113);
    vop(e, op_sub[2]);
    k32x4(e, 29);
    e.vop(cm.S.i32x4_lt_u);
    e.set(t_norm);
    // ok = i32x4.all_true(t_norm | (t_abs == 0))
    e.get(t_norm);
    e.get(t_abs);
    k32x4(e, 0);
    vop(e, op_eq[2]);
    e.vop(v128_or);
    e.vop(cm.S.i32x4_all_true);
    // rounded = (((t_abs + 0x0fff) + ((t_abs >> 13) & 1)) - (112 << 23)) >> 13
    e.get(src);
    e.k32(16);
    vop(e, op_shr_u[2]);
    k32x4(e, 0x8000);
    e.vop(v128_and);
    e.get(t_norm);
    e.get(t_abs);
    k32x4(e, 0x0fff);
    vop(e, op_add[2]);
    e.get(t_abs);
    e.k32(13);
    vop(e, op_shr_u[2]);
    k32x4(e, 1);
    e.vop(v128_and);
    vop(e, op_add[2]);
    k32x4(e, 112 << 23);
    vop(e, op_sub[2]);
    e.k32(13);
    vop(e, op_shr_u[2]);
    e.vop(v128_and);
    e.vop(v128_or);
    e.set(dst);
}

/// Push i32 "FPCR has `fpcr_mask` clear and FPSR.IXC is already sticky".
fn fpcrIxcMask(e: *Emit, fpcr_mask: u64) void {
    const ixc: u64 = @as(u64, c.FPSR_IXC) << 32;
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i64_load, 2, fpcr_off);
    e.k64(fpcr_mask | ixc);
    e.op(W.i64_and);
    e.k64(ixc);
    e.op(W.i64_eq);
}

/// Vector FP16 FADD/FSUB/FMUL/FDIV (.4H, .8H) via Wasm f32x4 SIMD.
fn emitFpBin16(e: *Emit, v: V, at: At) void {
    const fpcr_mask: u64 = @as(u64, (@as(u32, 3) << c.FPCR_RMODE_SHIFT) | c.FPCR_FZ16);
    fpcrIxcMask(e, fpcr_mask);
    e.open(W.@"if", W.void_t);
    // Low 4 lanes
    h4ToF32x4(e, v.n, false, lq, lq + 4, lq + 5);
    h4ToF32x4(e, v.m, false, lq + 1, lq + 4, lq + 5);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(lq);
    e.get(lq + 1);
    vop(e, v.code);
    e.set(lq + 2);
    f32x4ToH4(e, lq + 2, lq + 3, lq + 4, lq + 5);
    if (!v.q) {
        e.open(W.@"if", W.void_t);
        e.get(lq + 3);
        k128(e, 0, 0);
        vop(e, i16x8_narrow_i32x4_u);
        cm.setV(e, v.d); // high 64 bits already 0
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
    } else {
        e.open(W.@"if", W.void_t);
        // High 4 lanes
        h4ToF32x4(e, v.n, true, lq, lq + 4, lq + 5);
        h4ToF32x4(e, v.m, true, lq + 1, lq + 4, lq + 5);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        e.get(lq);
        e.get(lq + 1);
        vop(e, v.code);
        e.set(lq + 2);
        f32x4ToH4(e, lq + 2, lq + 6, lq + 4, lq + 5);
        e.open(W.@"if", W.void_t);
        e.get(lq + 3);
        e.get(lq + 6);
        vop(e, i16x8_narrow_i32x4_u);
        cm.setV(e, v.d);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
    }
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
    e.op(W.@"else");
    vecFpSlow(e, v, at);
    e.close();
}

/// FCVTL, FCVTL2 (H to S and S to D): exact for normal/+-0 H lanes in all modes.
fn emitFpCvtl(e: *Emit, v: V, at: At) void {
    if (v.size == 2) {
        h4ToF32x4(e, v.n, v.q, lq, lq + 4, lq + 5);
        e.open(W.@"if", W.void_t);
        e.get(lq);
        cm.setV(e, v.d);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        return;
    }'''),
        ('''fn emitFpCvtn(e: *Emit, v: V, at: At) void {
    const a_loc = lq;''',
         '''fn emitFpCvtn(e: *Emit, v: V, at: At) void {
    if (v.size == 2) {
        const fpcr_mask: u64 = @as(u64, (@as(u32, 3) << c.FPCR_RMODE_SHIFT) | c.FPCR_AHP | c.FPCR_FZ);
        fpcrIxcMask(e, fpcr_mask);
        e.open(W.@"if", W.void_t);
        get(e, v.n);
        e.set(lq);
        f32x4ToH4(e, lq, lq + 1, lq + 4, lq + 5);
        e.open(W.@"if", W.void_t);
        e.get(lq + 1);
        k128(e, 0, 0);
        vop(e, i16x8_narrow_i32x4_u);
        if (v.q) {
            e.set(lq + 2);
            get(e, v.d);
            e.get(lq + 2);
            shuffle(e, .{ 0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23 });
            cm.setV(e, v.d);
        } else {
            cm.setV(e, v.d);
        }
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        return;
    }
    const a_loc = lq;'''),
    ])

# ---------------------------------------------------------------------------
# 4. Tier-2 Hot-Region Capacity (16 initial Tier-1 -> up to 32 members / 48 KiB grown Tier-2)
# ---------------------------------------------------------------------------
if OPT_TIER2:
    edit('src/emu/jitcore.zig', [
        ('pub const buf_size = 32 * 1024;',
         'pub const buf_size = 48 * 1024;'),
        ('pub const max_members = 16;',
         'pub const max_members = 32;\npub const tier1_members = 16;'),
        ('''        fn gatherRegion(cpu: *Cpu, b: *Block, rg: *Region) void {
            const st = &cpu.priv.jit;
            const limit = @min(st.region_max, max_members);
            rg.idx[0] = blockIndex(cpu, b);
            rg.n = 1;
            if (limit <= 1 or selfLoop(cpu, b)) return;
            if (findRegion(cpu, b, limit)) |i| {
                for (st.members[i]) |m| {
                    if (m != 0 and usable(cpu, &cpu.priv.blocks[m - 1])) addMember(rg, m - 1);
                }
                freeSlot(cpu, i, .grow);
                st.grows += 1;
            }
            var extra: Neighbors = .{};
            pageWarm(cpu, b, rg, limit, &extra);''',
         '''        fn gatherRegion(cpu: *Cpu, b: *Block, rg: *Region) void {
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
            var extra: Neighbors = .{};
            pageWarm(cpu, b, rg, limit, &extra);'''),
    ])

# ---------------------------------------------------------------------------
# 5. Inline WebKit/JSC ARMv8.3-A Opcode: FJCVTZS (FEAT_JSCVT)
#    (Note: LDAPR/LDAPRB/LDAPRH FEAT_LRCPC is already inlined in atomic.zig by kw-v3-isa.py)
# ---------------------------------------------------------------------------
if OPT_JSC:
    edit('src/a64/jit/alu.zig', [
        ('                        .msr_nzcv => .write,',
         '                        .msr_nzcv, .fjcvtzs => .write,'),
    ])
    edit('src/a64/jit/generic.zig', [
        ('''    /// Scalar FP16 arithmetic (FEAT_FPHP): op 0 FMUL/FNMUL, 1 FDIV, 2 FADD, 3 FSUB
    farith16,''',
         '''    /// Scalar FP16 arithmetic (FEAT_FPHP): op 0 FMUL/FNMUL, 1 FDIV, 2 FADD, 3 FSUB
    farith16,
    /// JavaScript double-to-int32 conversion (FEAT_JSCVT): FJCVTZS Wd, Dn
    fjcvtzs,'''),
        ('''    // FCMP, FCMPE (single, double; register or #0.0)
    if (raw & 0xffa0_fc07 == 0x1e20_2000) {''',
         '''    // FEAT_JSCVT FJCVTZS Wd, Dn: 0001_1110_0111_1110_0000_00 Rn Rd
    if (raw & 0xffff_fc00 == 0x1e7e_0000) {
        return .{ .kind = .fjcvtzs, .d = d, .n = n, .raw = raw };
    }
    // FCMP, FCMPE (single, double; register or #0.0)
    if (raw & 0xffa0_fc07 == 0x1e20_2000) {'''),
        ('''        .pauth_nop, .xpac, .pauth_br, .ldraa => c.implemented & c.featureBit(.paca) != 0 and e.cpu().priv.a64.isa & c.featureBit(.paca) != 0,
        else => true,''',
         '''        .pauth_nop, .xpac, .pauth_br, .ldraa => c.implemented & c.featureBit(.paca) != 0 and e.cpu().priv.a64.isa & c.featureBit(.paca) != 0,
        .fjcvtzs => c.implemented & c.featureBit(.jscvt) != 0 and e.cpu().priv.a64.isa & c.featureBit(.jscvt) != 0,
        else => true,'''),
        ('        .fcmp => cm.rd(vlo(f.n)).with(if (f.zero) .{} else cm.rd(vlo(f.m))).with(.{ .flags_write = true }),',
         '        .fcmp => cm.rd(vlo(f.n)).with(if (f.zero) .{} else cm.rd(vlo(f.m))).with(.{ .flags_write = true }),\n        .fjcvtzs => cm.rd(vlo(f.n)).with(cm.wr(xs(f.d))).with(.{ .flags_write = true }),'),
        ('''        .fcvt16 => emitFcvt16(e, f, at),
        .farith16 => emitFarith16(e, f, at),''',
         '''        .fcvt16 => emitFcvt16(e, f, at),
        .farith16 => emitFarith16(e, f, at),
        .fjcvtzs => emitFjcvtzs(e, f, at),'''),
        ('    const f64_ne = 0x62;',
         '    const f64_eq = 0x61;\n    const f64_ne = 0x62;\n    const f64_ge = 0x66;\n    const i32_trunc_f64_s = 0xaa;\n    const f64_convert_i32_s = 0xb7;'),
        ('    if ((f.kind != .cvtz and f.kind != .cvta and f.kind != .cvtr) or f.vr) return cm.loadV(e, f.d);',
         '    if ((f.kind != .cvtz and f.kind != .cvta and f.kind != .cvtr and f.kind != .fjcvtzs) or f.vr) return cm.loadV(e, f.d);'),
        ('''/// Push the i32 "FPCR selects round to nearest".
fn fpcrFast(e: *Emit) void {''',
         '''/// Inline FJCVTZS Wd, Dn (FEAT_JSCVT):
/// Fast path for +0.0 and finite doubles in [-2^31, 2^31) (excluding -0.0):
/// exact integer doubles write Wd = u32(i), NZCV = Z with zero FPSR impact;
/// non-denormal fractional doubles in [-2^31, 2^31) with FPSR.IXC sticky write
/// Wd = u32(i), NZCV = 0; all other cases (NaN, Inf, -0.0, overflow, first IXC,
/// denormal) delegate to jitFp and reload both Wd and NZCV.
fn emitFjcvtzs(e: *Emit, f: Fast, at: At) void {
    const t0 = cm.l_t;
    const ln = srcLocal(e, vlo(f.n), cm.l_t + 4);
    const ixc: u64 = @as(u64, c.FPSR_IXC) << 32;
    // +0.0 fast path: always exact (Z = 1, Wd = 0, no FPSR flags)
    e.get(ln);
    e.op(W.i64_eqz);
    e.open(W.@"if", W.void_t);
    e.k64(0);
    cm.set(e, xs(f.d));
    e.k64(c.Z);
    e.set(cm.l_nzcv);
    e.op(W.@"else");
    // Finite non-zero double in [-2^31, 2^31) (excludes NaN, Inf, overflow, and -0.0)
    pushF(e, ln, true);
    e.kf(-2147483648.0);
    e.op(Fo.f64_ge);
    pushF(e, ln, true);
    e.kf(2147483648.0);
    e.op(Fo.f64_lt);
    e.op(W.i32_and);
    e.get(ln);
    e.k64(1);
    e.op(W.i64_shl);
    e.op(W.i64_eqz);
    e.op(W.i32_eqz);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    // t0 = u32(i32.trunc_f64_s(d)) (guaranteed in-range, cannot trap)
    pushF(e, ln, true);
    e.op(Fo.i32_trunc_f64_s);
    e.op(W.i64_ext_u);
    e.set(t0);
    // Exact integer check: f64(i32(t0)) == d
    e.get(t0);
    e.op(W.i32_wrap);
    e.op(Fo.f64_convert_i32_s);
    pushF(e, ln, true);
    e.op(Fo.f64_eq);
    e.open(W.@"if", W.void_t);
    e.get(t0);
    cm.set(e, xs(f.d));
    e.k64(c.Z);
    e.set(cm.l_nzcv);
    e.op(W.@"else");
    // Fractional non-denormal (exponent != 0) with FPSR.IXC already set: NZCV = 0
    e.get(ln);
    e.k64(52);
    e.op(W.i64_shr_u);
    e.k64(0x7ff);
    e.op(W.i64_and);
    e.op(W.i64_eqz);
    e.op(W.i32_eqz);
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i64_load, 2, fpcr_off);
    e.k64(ixc);
    e.op(W.i64_and);
    e.op(W.i64_eqz);
    e.op(W.i32_eqz);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(t0);
    cm.set(e, xs(f.d));
    e.k64(0);
    e.set(cm.l_nzcv);
    e.op(W.@"else");
    fpSlow(e, f, at);
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i64_load32_u, 2, cm.off(ops.nzcv_slot));
    e.set(cm.l_nzcv);
    e.close();
    e.close();
    e.op(W.@"else");
    fpSlow(e, f, at);
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i64_load32_u, 2, cm.off(ops.nzcv_slot));
    e.set(cm.l_nzcv);
    e.close();
    e.close();
    alu.exactNow(e);
}

/// Push the i32 "FPCR selects round to nearest".
fn fpcrFast(e: *Emit) void {'''),
    ])

# 6. Append v6 JIT unit + lockstep tests
test_file = Path('kw-v6-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v6-opt (dtlb_region={OPT_DTLB_REGION}, ic={OPT_IC}, vec_fp16={OPT_VEC_FP16}, tier2={OPT_TIER2}, jsc={OPT_JSC}) to {target}')
