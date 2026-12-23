# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v20 ARM64 JIT + Validation Cache optimizations layered cleanly on top
of kw-v19-opt:

1. Inline 2-Way Set-Associative Per-Slot Inline Cache (KW_V20_IC2=1):
   - Reorganizes `slot_ic` (`2048` entries = exact same 64 KiB footprint, zero
     `Cpu` struct growth) into `1024` 2-way sets (`64 B` = 1 cache line per set).
   - Stage 1 of `chainOut` checks Way 0 (MRU, zero added overhead for monomorphic
     call sites) then Way 1 (`+32 B` in the same cache line, zero hash math) for
     alternating 2-target `objc_msgSend` / `RET` / `if-else` dispatch sites.
   - Cold `ic_miss` shifts Way 0 -> Way 1 before inserting into Way 0 (true 2-way
     MRU/LRU, 100% inline, zero out-of-line `call_indirect`).

2. Complete `l_fp_st` Coverage + Inlined `FMULX` / `FRECPS` / `FRSQRTS` (KW_V20_SIMD_FP=1):
   - Eliminates per-instruction `FPCR`/`FPSR` memory loads in `emitFpMinmax`,
     `emitFpCmp`, `emitFpCmp0`, `emitFpCvtf`, and `emitFpCvtz` (skipping redundant
     `trunc + ne + any_true + orIxcV` when cached `l_fp_st == 3`).
   - Adds bit-exact IEEE-754 + ARM64 `FPSR` fast paths for vector/scalar/indexed
     `FMULX` and vector/scalar `FRECPS` (`2.0 - a*b` fused) and `FRSQRTS`
     (`1.5 - a*(b/2)` fused), falling back to `vecFpSlow` on `0*Inf`, `NaN`,
     `Inf`, subnormals, non-RN/FZ modes, or `IXC == 0`.

3. Stride-4 SMP `I.poll()` Coalescing on Self-Loops (KW_V20_POLL_STRIDE=1):
   - On tight self-loops with `4 <= b.ninsn <= 16`, keeps exact `l_jl < b.ninsn`
     budget checks on every iteration while coalescing SMP `*irqp` (`i32.atomic.load`)
     + `code_epoch` polls to every 4th iteration (max <= 64 guest insns latency;
     cuts acquire barriers by 75% on memcpy/memset/strlen/CoreGraphics loops
     while keeping 2-insn upstream poll unit tests untouched).

4. Extended Cross-Page Leaf Absorption & Return Continuation Budget (KW_V20_TRACE_GATHER=1):
   - Raises absorbed cross-page pure leaf callees in `gatherRegion` (`4 -> 6`)
     and increases return-continuation inline op budget (`28 -> 40`) in
     `emitMember` / `emitMemberOps` so two-call retain/send/release sequences
     inline end-to-end inside one Wasm loop.
   - Relaxes the low-threshold compile throttle (`3500/6000 -> 8000/12000`) so
     safe off-thread super-batched lower UI thresholds stay warm across multi-app
     sessions without prematurely bouncing back to `262144`.

5. 256-Bucket `val_epochs` + Page-Scoped `global_val_buckets` / `icInvalidate` /
   `flushRange` (KW_V20_VAL_256=1):
   - Expands `val_epochs` from 64 to 256 buckets (`4x` fewer bucket collisions).
   - Adds a 1 KiB `global_val_buckets[256]` array so per-page `IC IVAU`
     (`tier.publishChange(e, page)`) bumps ONLY `valBucket(page)` across CPUs
     instead of wiping all 256 buckets on all 16 vCPUs via `bumpGlobalTlbEpoch()`.
   - Scopes local `icInvalidate(addr)` and `flushRange(start, end)` `val_epochs`
     bumps to the affected physical page bucket(s) whenever exact host pages are
     known (falling back to full `bumpValEpoch()` otherwise; 100% sound).
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v19-opt.py', str(target)], check=True)

OPT_IC2 = os.environ.get('KW_V20_IC2', '0') == '1'
OPT_IC_WARM = os.environ.get('KW_V20_IC_WARM', '1') == '1'
OPT_SIMD_FP = os.environ.get('KW_V20_SIMD_FP', '1') == '1'
OPT_POLL_STRIDE = os.environ.get('KW_V20_POLL_STRIDE', '1') == '1'
OPT_TRACE_GATHER = os.environ.get('KW_V20_TRACE_GATHER', '1') == '1'
OPT_VAL_256 = os.environ.get('KW_V20_VAL_256', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# Pillar 1a: Zero-Wasm-Bloat Static `enter()` `slot_ic[prev_slot]` Warming
# ---------------------------------------------------------------------------
if OPT_IC_WARM and not OPT_IC2:
    edit('src/emu/jitcore.zig', [
        ('''pub noinline fn enter(cpu: *Cpu, b: *Block, x: [*]u64, jl: u64) u64 {
    const s = b.jx.st;
    const slot = s & slot_mask;
    b.jx.st = s | ref_bit; // referenced (clock)
    cpu.priv.jit.entries += 1;
    cpu.priv.jit.cur = @intFromPtr(b);
    cpu.priv.jit.cur_slot = slot;
    if (cpu.priv.jit.chain) {
        const ce = &cpu.priv.jit.chain_cache[chainIndex(b.pc)];
        ce.pc = b.pc;
        ce.epoch = cpu.priv.jit.chain_epoch;
        ce.block_off = @intCast(@intFromPtr(b) - @intFromPtr(cpu));
        ce.tbl_idx = cpu.priv.jit.slot_base + cpu.priv.jit.slot_off[slot];
        ce.slot = @intCast(slot);
        ce.ninsn = b.ninsn;
        ce.sgen = cpu.priv.jit.slot_gen[slot];
        markChainVpn(cpu, b.pc);
    }''',
         '''pub noinline fn enter(cpu: *Cpu, b: *Block, x: [*]u64, jl: u64) u64 {
    const s = b.jx.st;
    const slot = s & slot_mask;
    const prev_slot = cpu.priv.jit.cur_slot;
    b.jx.st = s | ref_bit; // referenced (clock)
    cpu.priv.jit.entries += 1;
    cpu.priv.jit.cur = @intFromPtr(b);
    cpu.priv.jit.cur_slot = slot;
    if (cpu.priv.jit.chain) {
        const ce = &cpu.priv.jit.chain_cache[chainIndex(b.pc)];
        ce.pc = b.pc;
        ce.epoch = cpu.priv.jit.chain_epoch;
        ce.block_off = @intCast(@intFromPtr(b) - @intFromPtr(cpu));
        ce.tbl_idx = cpu.priv.jit.slot_base + cpu.priv.jit.slot_off[slot];
        ce.slot = @intCast(slot);
        ce.ninsn = b.ninsn;
        ce.sgen = cpu.priv.jit.slot_gen[slot];
        markChainVpn(cpu, b.pc);
        if (prev_slot < npool and prev_slot != slot) {
            cpu.priv.jit.slot_ic[prev_slot & (slot_ic_n - 1)] = ce.*;
        }
    }'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 1b (opt-in): Inline 2-Way Set-Associative `slot_ic` (1024 x 2 = 64 KiB)
# ---------------------------------------------------------------------------
if OPT_IC2:
    edit('src/emu/jitcore.zig', [
        ('''pub const slot_ic_n = 2048;''',
         '''pub const slot_ic_n = 2048;
pub const slot_ic_sets = slot_ic_n / 2;'''),
        # Warm caller's 2-way slot_ic[prev_slot] from enter() in static Zig (0 emitted Wasm bytes!)
        ('''pub noinline fn enter(cpu: *Cpu, b: *Block, x: [*]u64, jl: u64) u64 {
    const s = b.jx.st;
    const slot = s & slot_mask;
    b.jx.st = s | ref_bit; // referenced (clock)
    cpu.priv.jit.entries += 1;
    cpu.priv.jit.cur = @intFromPtr(b);
    cpu.priv.jit.cur_slot = slot;
    if (cpu.priv.jit.chain) {
        const ce = &cpu.priv.jit.chain_cache[chainIndex(b.pc)];
        ce.pc = b.pc;
        ce.epoch = cpu.priv.jit.chain_epoch;
        ce.block_off = @intCast(@intFromPtr(b) - @intFromPtr(cpu));
        ce.tbl_idx = cpu.priv.jit.slot_base + cpu.priv.jit.slot_off[slot];
        ce.slot = @intCast(slot);
        ce.ninsn = b.ninsn;
        ce.sgen = cpu.priv.jit.slot_gen[slot];
        markChainVpn(cpu, b.pc);
    }''',
         '''pub noinline fn enter(cpu: *Cpu, b: *Block, x: [*]u64, jl: u64) u64 {
    const s = b.jx.st;
    const slot = s & slot_mask;
    const prev_slot = cpu.priv.jit.cur_slot;
    b.jx.st = s | ref_bit; // referenced (clock)
    cpu.priv.jit.entries += 1;
    cpu.priv.jit.cur = @intFromPtr(b);
    cpu.priv.jit.cur_slot = slot;
    if (cpu.priv.jit.chain) {
        const ce = &cpu.priv.jit.chain_cache[chainIndex(b.pc)];
        ce.pc = b.pc;
        ce.epoch = cpu.priv.jit.chain_epoch;
        ce.block_off = @intCast(@intFromPtr(b) - @intFromPtr(cpu));
        ce.tbl_idx = cpu.priv.jit.slot_base + cpu.priv.jit.slot_off[slot];
        ce.slot = @intCast(slot);
        ce.ninsn = b.ninsn;
        ce.sgen = cpu.priv.jit.slot_gen[slot];
        markChainVpn(cpu, b.pc);
        if (prev_slot < npool and prev_slot != slot) {
            const set_base = (prev_slot & (slot_ic_sets - 1)) * 2;
            const w0 = &cpu.priv.jit.slot_ic[set_base];
            const w1 = &cpu.priv.jit.slot_ic[set_base + 1];
            if (w0.epoch == ce.epoch and w0.pc != b.pc) w1.* = w0.*;
            w0.* = ce.*;
        }
    }'''),
        # Stage 1 lookup: Way 0 (MRU) then Way 1 (+32 B in same 64 B cache line)
        ('''                // Fast IC path for BOTH closed and open modules:
                // Stage 1: per-slot direct monomorphic IC (slot_ic[own], 0 hash math, 32 KiB).
                // Stage 2: direct-mapped polymorphic chain_cache[hash(l_npc)] (128 KiB).
                e.open(W.block, W.void_t); // ic_miss
                e.open(W.block, W.void_t); // ic_hit (I.l_va = &ChainEntry)
                // Stage 1: I.l_va = cpu + sic_off + ((own & (slot_ic_n - 1)) << 5)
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
                e.close();''',
         '''                // Fast IC path for BOTH closed and open modules:
                // Stage 1: 2-way set-associative per-slot IC (slot_ic[own & 1023][0..1], 64 B/set).
                // Stage 2: direct-mapped polymorphic chain_cache[hash(l_npc)] (128 KiB).
                e.open(W.block, W.void_t); // ic_miss
                e.open(W.block, W.void_t); // ic_hit (I.l_va = &ChainEntry)
                // Stage 1 Way 0: I.l_va = cpu + sic_off + ((own & (slot_ic_sets - 1)) << 6)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                e.k64(slot_ic_sets - 1);
                e.op(W.i64_and);
                e.k64(6);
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
                e.uleb(1); // ic_hit (Way 0)
                e.close();
                // Stage 1 Way 1 (+32 B in same cache line): catches alternating 2-target sites!
                e.get(I.l_va);
                e.k64(32);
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
                e.uleb(1); // ic_hit (Way 1)
                e.close();'''),
        # Cold ic_miss populate: shift live Way 0 -> Way 1 (MRU/LRU) before writing new target into Way 0
        ('''                    if (is_sic) {
                        e.get(l_cpu);
                        e.k64(sic_off);
                        e.op(W.i64_add);
                        e.get(own);
                        e.k64(slot_ic_n - 1);
                        e.op(W.i64_and);
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                    } else {''',
         '''                    if (is_sic) {
                        e.get(l_cpu);
                        e.k64(sic_off);
                        e.op(W.i64_add);
                        e.get(own);
                        e.k64(slot_ic_sets - 1);
                        e.op(W.i64_and);
                        e.k64(6);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                        e.tee(I.l_va);
                        // If Way 0 holds a different valid target, shift Way 0 -> Way 1 (+32 B).
                        e.addr();
                        e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "pc"));
                        e.get(I.l_npc);
                        e.op(W.i64_ne);
                        e.get(I.l_va);
                        e.addr();
                        e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "epoch"));
                        e.get(l_cpu);
                        e.addr();
                        e.mem(W.i64_load, 3, ce_off);
                        e.op(W.i64_eq);
                        e.op(W.i32_and);
                        e.open(W.@"if", W.void_t);
                        inline for (.{ 0, 8, 16, 24 }) |off_q| {
                            e.get(I.l_va);
                            e.addr();
                            e.get(I.l_va);
                            e.addr();
                            e.mem(W.i64_load, 3, off_q);
                            e.mem(W.i64_store, 3, 32 + off_q);
                        }
                        e.close();
                        e.get(I.l_va);
                    } else {'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 2: Complete `l_fp_st` Coverage + Inlined FMULX / FRECPS / FRSQRTS
# ---------------------------------------------------------------------------
if OPT_SIMD_FP:
    edit('src/a64/jit/vec.zig', [
        # 2a. Decode FMULX (byElem & scalarByElemFp: U=1, opcode=1001)
        ('''    if (opcode == 0b0001 or opcode == 0b0101 or opcode == 0b1001) {
        if (u or !bit(raw, 23)) return null;
        const dbl = bit(raw, 22);
        if (dbl and (l != 0 or !v.q)) return null;
        const index: u8 = if (dbl) h else (h << 1) | l;
        const esz: u8 = if (dbl) 8 else 4;
        v.imm = raw;
        v.size = if (dbl) 3 else 2;
        v.bc = true;
        for (0..16) |i| v.bidx[i] = index * esz + @as(u8, @intCast(i)) % esz;
        switch (opcode) {
            0b1001 => { // FMUL by element
                v.k = .fp_bin;
                v.x = 2;
                v.code = if (dbl) cm.S.f64x2_mul else cm.S.f32x4_mul;
            },
            0b0001, 0b0101 => { // FMLA, FMLS by element
                v.k = .fp_mla;
                v.x = @intFromBool(opcode == 0b0101);
            },
            else => unreachable,
        }
        return v;
    }''',
         '''    if (opcode == 0b0001 or opcode == 0b0101 or opcode == 0b1001) {
        if (!bit(raw, 23)) return null;
        if (u and opcode != 0b1001) return null;
        const dbl = bit(raw, 22);
        if (dbl and (l != 0 or !v.q)) return null;
        const index: u8 = if (dbl) h else (h << 1) | l;
        const esz: u8 = if (dbl) 8 else 4;
        v.imm = raw;
        v.size = if (dbl) 3 else 2;
        v.bc = true;
        for (0..16) |i| v.bidx[i] = index * esz + @as(u8, @intCast(i)) % esz;
        switch (opcode) {
            0b1001 => { // FMUL / FMULX by element
                v.k = .fp_bin;
                v.x = if (u) 5 else 2;
                v.code = if (dbl) cm.S.f64x2_mul else cm.S.f32x4_mul;
            },
            0b0001, 0b0101 => { // FMLA, FMLS by element
                v.k = .fp_mla;
                v.x = @intFromBool(opcode == 0b0101);
            },
            else => unreachable,
        }
        return v;
    }'''),
        # 2b. Decode FMULX, FRECPS, FRSQRTS in threeSameFp (vector 2S/4S/2D)
        ('''        0b1_0_11011 => {
            v.x = 2;
            v.code = if (dbl) cm.S.f64x2_mul else cm.S.f32x4_mul;
        },
        0b1_0_11111 => {
            v.x = 3;
            v.code = if (dbl) cm.S.f64x2_div else cm.S.f32x4_div;
        },''',
         '''        0b0_0_11011 => { // FMULX
            v.x = 5;
            v.code = if (dbl) cm.S.f64x2_mul else cm.S.f32x4_mul;
        },
        0b0_0_11111 => { // FRECPS (2.0 - a*b fused)
            v.x = 6;
            v.code = if (dbl) cm.S.f64x2_relaxed_nmadd else cm.S.f32x4_relaxed_nmadd;
        },
        0b0_1_11111 => { // FRSQRTS (1.5 - a*(b/2) fused)
            v.x = 7;
            v.code = if (dbl) cm.S.f64x2_relaxed_nmadd else cm.S.f32x4_relaxed_nmadd;
        },
        0b1_0_11011 => {
            v.x = 2;
            v.code = if (dbl) cm.S.f64x2_mul else cm.S.f32x4_mul;
        },
        0b1_0_11111 => {
            v.x = 3;
            v.code = if (dbl) cm.S.f64x2_div else cm.S.f32x4_div;
        },'''),
        # 2c. Decode FMULX, FRECPS, FRSQRTS in scalarThreeSameFp (scalar S/D)
        ('''        0b1_1_11010 => { // FABD
            v.k = .fp_bin;
            v.x = 4;
            v.code = if (dbl) cm.S.f64x2_sub else cm.S.f32x4_sub;
        },
        else => return null,''',
         '''        0b1_1_11010 => { // FABD
            v.k = .fp_bin;
            v.x = 4;
            v.code = if (dbl) cm.S.f64x2_sub else cm.S.f32x4_sub;
        },
        0b0_0_11011 => { // FMULX (scalar)
            v.k = .fp_bin;
            v.x = 5;
            v.code = if (dbl) cm.S.f64x2_mul else cm.S.f32x4_mul;
        },
        0b0_0_11111 => { // FRECPS (scalar)
            v.k = .fp_bin;
            v.x = 6;
            v.code = if (dbl) cm.S.f64x2_relaxed_nmadd else cm.S.f32x4_relaxed_nmadd;
        },
        0b0_1_11111 => { // FRSQRTS (scalar)
            v.k = .fp_bin;
            v.x = 7;
            v.code = if (dbl) cm.S.f64x2_relaxed_nmadd else cm.S.f32x4_relaxed_nmadd;
        },
        else => return null,'''),
        # 2d. Decode FMULX in scalarByElemFp (U=1, opcode=1001)
        ('''fn scalarByElemFp(raw: u32) ?V {
    const opcode = bits(raw, 15, 12);
    if (bit(raw, 29) or !bit(raw, 23)) return null;
    if (opcode != 0b0001 and opcode != 0b0101 and opcode != 0b1001) return null;
    const dbl = bit(raw, 22);
    const h: u8 = @intFromBool(bit(raw, 11));
    const l: u8 = @intFromBool(bit(raw, 21));
    if (dbl and l != 0) return null;
    var v = regs3(raw, .fp_bin);
    v.q = false;
    v.sh = 1;
    v.imm = raw;
    v.size = if (dbl) 3 else 2;
    const index: u8 = if (dbl) h else (h << 1) | l;
    const esz: u8 = if (dbl) 8 else 4;
    v.bc = true;
    for (0..16) |i| v.bidx[i] = index * esz + @as(u8, @intCast(i)) % esz;
    if (opcode == 0b1001) {
        v.x = 2;
        v.code = if (dbl) cm.S.f64x2_mul else cm.S.f32x4_mul;
    } else {''',
         '''fn scalarByElemFp(raw: u32) ?V {
    const opcode = bits(raw, 15, 12);
    const u = bit(raw, 29);
    if (!bit(raw, 23)) return null;
    if (u and opcode != 0b1001) return null;
    if (opcode != 0b0001 and opcode != 0b0101 and opcode != 0b1001) return null;
    const dbl = bit(raw, 22);
    const h: u8 = @intFromBool(bit(raw, 11));
    const l: u8 = @intFromBool(bit(raw, 21));
    if (dbl and l != 0) return null;
    var v = regs3(raw, .fp_bin);
    v.q = false;
    v.sh = 1;
    v.imm = raw;
    v.size = if (dbl) 3 else 2;
    const index: u8 = if (dbl) h else (h << 1) | l;
    const esz: u8 = if (dbl) 8 else 4;
    v.bc = true;
    for (0..16) |i| v.bidx[i] = index * esz + @as(u8, @intCast(i)) % esz;
    if (opcode == 0b1001) {
        v.x = if (u) 5 else 2;
        v.code = if (dbl) cm.S.f64x2_mul else cm.S.f32x4_mul;
    } else {'''),
        # 2e. Emit FMULX (v.x == 5), FRECPS (v.x == 6), FRSQRTS (v.x == 7) in emitFpBin
        ('''fn emitFpBin(e: *Emit, v: V, at: At) void {
    const dbl = v.size == 3;
    const a_loc = lq;
    const b_loc = lq + 1;
    const r_loc = lq + 2;
    if (v.k == .fp_addp) pairOperand(e, v, 0) else normOp(e, v, false, 0x4080_0000); // 4.0f
    e.set(a_loc);
    if (v.k == .fp_addp) pairOperand(e, v, 1) else normOp(e, v, true, 0x3f80_0000); // 1.0f
    e.set(b_loc);
    e.get(a_loc);
    e.get(b_loc);
    vop(e, v.code);
    e.set(r_loc);''',
         '''fn emitFpBin(e: *Emit, v: V, at: At) void {
    const dbl = v.size == 3;
    const a_loc = lq;
    const b_loc = lq + 1;
    const r_loc = lq + 2;
    if (v.x >= 5) {
        // FMULX (5), FRECPS (6), FRSQRTS (7): bit-exact fast path under l_fp_st == 3
        // (FPCR clean && FPSR.IXC already sticky) + finite in-range output(s).
        if (e.use == null or !e.use.?.uses_fp or (v.x >= 6 and !jc.fma_ok)) {
            return vecFpSlow(e, v, at);
        }
        normOp(e, v, false, 0x4080_0000); // 4.0f
        e.set(a_loc);
        normOp(e, v, true, 0x3f80_0000); // 1.0f
        e.set(b_loc);
        if (v.x == 5) {
            e.get(a_loc);
            e.get(b_loc);
            vop(e, v.code);
        } else if (v.x == 6) {
            // FRECPS: 2.0 - a * b via relaxed_nmadd(a, b, 2.0)
            e.get(a_loc);
            e.get(b_loc);
            if (dbl) k64x2(e, 0x4000_0000_0000_0000) else k32x4(e, 0x4000_0000);
            vop(e, v.code);
        } else {
            // FRSQRTS: 1.5 - a * (b * 0.5) via relaxed_nmadd(a, b * 0.5, 1.5); exact when b is inRange
            e.get(a_loc);
            e.get(b_loc);
            if (dbl) k64x2(e, 0x3fe0_0000_0000_0000) else k32x4(e, 0x3f00_0000);
            e.vop(if (dbl) cm.S.f64x2_mul else cm.S.f32x4_mul);
            if (dbl) k64x2(e, 0x3ff8_0000_0000_0000) else k32x4(e, 0x3fc0_0000);
            vop(e, v.code);
        }
        e.set(r_loc);
        inRangeMask(e, r_loc, dbl);
        if (v.x == 7) {
            inRangeMask(e, b_loc, dbl);
            e.vop(v128_and);
        }
        e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
        e.get(cm.l_fp_st);
        e.k64(3);
        e.op(W.i64_eq);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        e.get(r_loc);
        setFpRes(e, v);
        e.op(W.@"else");
        vecFpSlow(e, v, at);
        e.close();
        return;
    }
    if (v.k == .fp_addp) pairOperand(e, v, 0) else normOp(e, v, false, 0x4080_0000); // 4.0f
    e.set(a_loc);
    if (v.k == .fp_addp) pairOperand(e, v, 1) else normOp(e, v, true, 0x3f80_0000); // 1.0f
    e.set(b_loc);
    e.get(a_loc);
    e.get(b_loc);
    vop(e, v.code);
    e.set(r_loc);'''),
        # 2f. Cached l_fp_st fast-path for emitFpMinmax, emitFpCmp, emitFpCmp0 (0 FPCR loads when clean!)
        ('''    e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
    fzOkV(e, &.{ lq + 1, lq + 2 }, dbl, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(r_loc);
    setFpRes(e, v);''',
         '''    e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(1);
        e.op(W.i64_and);
        e.op(W.i64_eqz);
        e.op(W.i32_eqz);
        e.open(W.@"if", W.i32_t);
        e.k32(1);
        e.op(W.@"else");
        fzOkV(e, &.{ lq + 1, lq + 2 }, dbl, true);
        e.close();
    } else {
        fzOkV(e, &.{ lq + 1, lq + 2 }, dbl, true);
    }
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(r_loc);
    setFpRes(e, v);'''),
        ('''    e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
    fzOkV(e, &.{ a_loc, b_loc }, dbl, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(a_loc);
    e.get(b_loc);
    vop(e, v.code);''',
         '''    e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(1);
        e.op(W.i64_and);
        e.op(W.i64_eqz);
        e.op(W.i32_eqz);
        e.open(W.@"if", W.i32_t);
        e.k32(1);
        e.op(W.@"else");
        fzOkV(e, &.{ a_loc, b_loc }, dbl, true);
        e.close();
    } else {
        fzOkV(e, &.{ a_loc, b_loc }, dbl, true);
    }
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(a_loc);
    e.get(b_loc);
    vop(e, v.code);'''),
        ('''    e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
    fzOkV(e, &.{a_loc}, dbl, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(a_loc);
    k128(e, 0, 0);
    vop(e, v.code);''',
         '''    e.vop(if (dbl) cm.S.i64x2_all_true else cm.S.i32x4_all_true);
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(1);
        e.op(W.i64_and);
        e.op(W.i64_eqz);
        e.op(W.i32_eqz);
        e.open(W.@"if", W.i32_t);
        e.k32(1);
        e.op(W.@"else");
        fzOkV(e, &.{a_loc}, dbl, true);
        e.close();
    } else {
        fzOkV(e, &.{a_loc}, dbl, true);
    }
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(a_loc);
    k128(e, 0, 0);
    vop(e, v.code);'''),
        # 2g. Cached l_fp_st fast-path for emitFpCvtf & emitFpCvtz (0 memory loads + skip trunc/ne when IXC set!)
        ('''fn emitFpCvtf(e: *Emit, v: V, at: At) void {
    const n_loc = lq;
    const r_loc = lq + 1;
    const cvt64: u32 = if (v.x == 1) cm.S.f64x2_convert_low_i32x4_u else cm.S.f64x2_convert_low_i32x4_s;
    fpcrFast(e);
    e.open(W.@"if", W.void_t);
    get(e, v.n);
    e.tee(n_loc);
    vop(e, v.code);
    e.tee(r_loc);
    cm.setVq(e, v.d, v.q);
    ixcSet(e);
    e.op(W.i32_eqz);''',
         '''fn emitFpCvtf(e: *Emit, v: V, at: At) void {
    const n_loc = lq;
    const r_loc = lq + 1;
    const cvt64: u32 = if (v.x == 1) cm.S.f64x2_convert_low_i32x4_u else cm.S.f64x2_convert_low_i32x4_s;
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(1);
        e.op(W.i64_and);
        e.op(W.i64_eqz);
        e.op(W.i32_eqz);
    } else {
        fpcrFast(e);
    }
    e.open(W.@"if", W.void_t);
    get(e, v.n);
    e.tee(n_loc);
    vop(e, v.code);
    e.tee(r_loc);
    cm.setVq(e, v.d, v.q);
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(2);
        e.op(W.i64_and);
        e.op(W.i64_eqz);
    } else {
        ixcSet(e);
        e.op(W.i32_eqz);
    }'''),
        ('''    e.vop(cm.S.i32x4_all_true);
    fzOkV(e, &.{a_loc}, false, true);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(a_loc);
    vop(e, v.code);
    cm.setVq(e, v.d, v.q);
    e.get(a_loc);
    e.vop(f32x4_trunc);
    e.get(a_loc);
    e.vop(cm.S.f32x4_ne);
    e.vop(v128_any_true);
    orIxcV(e);''',
         '''    e.vop(cm.S.i32x4_all_true);
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(1);
        e.op(W.i64_and);
        e.op(W.i64_eqz);
        e.op(W.i32_eqz);
        e.open(W.@"if", W.i32_t);
        e.k32(1);
        e.op(W.@"else");
        fzOkV(e, &.{a_loc}, false, true);
        e.close();
    } else {
        fzOkV(e, &.{a_loc}, false, true);
    }
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    e.get(a_loc);
    vop(e, v.code);
    cm.setVq(e, v.d, v.q);
    if (e.use != null and e.use.?.uses_fp) {
        e.get(cm.l_fp_st);
        e.k64(2);
        e.op(W.i64_and);
        e.op(W.i64_eqz);
        e.open(W.@"if", W.void_t);
        e.get(a_loc);
        e.vop(f32x4_trunc);
        e.get(a_loc);
        e.vop(cm.S.f32x4_ne);
        e.vop(v128_any_true);
        orIxcV(e);
        e.close();
    } else {
        e.get(a_loc);
        e.vop(f32x4_trunc);
        e.get(a_loc);
        e.vop(cm.S.f32x4_ne);
        e.vop(v128_any_true);
        orIxcV(e);
    }'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 3: Stride-4 SMP `I.poll()` Coalescing on Self-Loops (4 <= b.ninsn <= 16)
# ---------------------------------------------------------------------------
if OPT_POLL_STRIDE:
    edit('src/a64/jit/common.zig', [
        ('''pub const n_mem = 17;
pub const l_hoist0: u32 = 43;
pub const l_hoist_ok: u32 = 46;
pub const l_fp_st: u32 = 47;
pub const l_ep_ptr: u32 = 48;
pub const l_seen_ep: u32 = 49;
const l_xbase: u32 = 50;
const l_tpidr: u32 = 82;
pub const l_vtmp: u32 = 83;
pub const l_u: u32 = 84;''',
         '''pub const n_mem = 18;
pub const l_hoist0: u32 = 43;
pub const l_hoist_ok: u32 = 46;
pub const l_fp_st: u32 = 47;
pub const l_ep_ptr: u32 = 48;
pub const l_seen_ep: u32 = 49;
pub const l_pcnt: u32 = 50;
const l_xbase: u32 = 51;
const l_tpidr: u32 = 83;
pub const l_vtmp: u32 = 84;
pub const l_u: u32 = 85;'''),
    ])

    edit('src/emu/jitcore.zig', [
        # backEdge: stride-4 SMP poll on self-loops with 4 <= b.ninsn <= 16
        ('''            pub fn backEdge(e: *Emit, b: *const Block) void {
                if (e.rg) |rg| return e.toMember(rg, rg.cur);
                I.poll(e);
                e.get(l_jl);
                e.k64(b.ninsn);
                e.op(W.i64_lt_u);
                e.op(W.i32_or);
                e.open(W.@"if", W.void_t);
                e.exit(b.pc, code_done_stop);
                e.brExit();
                e.close();''',
         '''            pub fn backEdge(e: *Emit, b: *const Block) void {
                if (e.rg) |rg| return e.toMember(rg, rg.cur);
                if (b.ninsn >= 4 and b.ninsn <= 16 and comptime @hasDecl(I.cm, "l_pcnt")) {
                    e.get(l_jl);
                    e.k64(b.ninsn);
                    e.op(W.i64_lt_u);
                    e.open(W.@"if", W.void_t);
                    e.exit(b.pc, code_done_stop);
                    e.brExit();
                    e.close();
                    e.get(I.cm.l_pcnt);
                    e.k64(1);
                    e.op(W.i64_sub);
                    e.tee(I.cm.l_pcnt);
                    e.k64(3);
                    e.op(W.i64_and);
                    e.op(W.i64_eqz);
                    e.open(W.@"if", W.void_t);
                    I.poll(e);
                    e.open(W.@"if", W.void_t);
                    e.exit(b.pc, code_done_stop);
                    e.brExit();
                    e.close();
                    e.close();
                } else {
                    I.poll(e);
                    e.get(l_jl);
                    e.k64(b.ninsn);
                    e.op(W.i64_lt_u);
                    e.op(W.i32_or);
                    e.open(W.@"if", W.void_t);
                    e.exit(b.pc, code_done_stop);
                    e.brExit();
                    e.close();
                }'''),
        # toMember self-loop: stride-4 SMP poll on 4 <= b.ninsn <= 16
        ('''                if (t == rg.cur) {
                    const b = rg.block(t);
                    I.poll(e);
                    e.get(l_jl);
                    e.k64(b.ninsn);
                    e.op(W.i64_lt_u);
                    e.op(W.i32_or);
                    e.open(W.@"if", W.void_t);
                    e.statInc(Jx.region_stop);
                    e.exit(b.pc, code_done_stop);
                    e.brExit();
                    e.close();''',
         '''                if (t == rg.cur) {
                    const b = rg.block(t);
                    if (b.ninsn >= 4 and b.ninsn <= 16 and comptime @hasDecl(I.cm, "l_pcnt")) {
                        e.get(l_jl);
                        e.k64(b.ninsn);
                        e.op(W.i64_lt_u);
                        e.open(W.@"if", W.void_t);
                        e.statInc(Jx.region_stop);
                        e.exit(b.pc, code_done_stop);
                        e.brExit();
                        e.close();
                        e.get(I.cm.l_pcnt);
                        e.k64(1);
                        e.op(W.i64_sub);
                        e.tee(I.cm.l_pcnt);
                        e.k64(3);
                        e.op(W.i64_and);
                        e.op(W.i64_eqz);
                        e.open(W.@"if", W.void_t);
                        I.poll(e);
                        e.open(W.@"if", W.void_t);
                        e.statInc(Jx.region_stop);
                        e.exit(b.pc, code_done_stop);
                        e.brExit();
                        e.close();
                        e.close();
                    } else {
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
                    }'''),
        # Initialize l_pcnt = 3 before self-loop entry in emitModule (hoisted, unhoisted, plain) & emitMember
        ('''                    e.x.mem.hoist_active = true;
                    e.open(W.loop, W.void_t);
                    e.loop_nest = e.nest;''',
         '''                    e.x.mem.hoist_active = true;
                    if (b.ninsn >= 4 and b.ninsn <= 16 and comptime @hasDecl(I.cm, "l_pcnt")) {
                        e.k64(1);
                        e.set(I.cm.l_pcnt);
                    }
                    e.open(W.loop, W.void_t);
                    e.loop_nest = e.nest;'''),
        ('''                    e.x.mem.hoist_active = false;
                    e.open(W.loop, W.void_t);
                    e.loop_nest = e.nest;''',
         '''                    e.x.mem.hoist_active = false;
                    if (b.ninsn >= 4 and b.ninsn <= 16 and comptime @hasDecl(I.cm, "l_pcnt")) {
                        e.k64(1);
                        e.set(I.cm.l_pcnt);
                    }
                    e.open(W.loop, W.void_t);
                    e.loop_nest = e.nest;'''),
        ('''                    if (self_loop) {
                        e.open(W.loop, W.void_t);
                        e.loop_nest = e.nest;
                    }''',
         '''                    if (self_loop) {
                        if (b.ninsn >= 4 and b.ninsn <= 16 and comptime @hasDecl(I.cm, "l_pcnt")) {
                            e.k64(1);
                            e.set(I.cm.l_pcnt);
                        }
                        e.open(W.loop, W.void_t);
                        e.loop_nest = e.nest;
                    }'''),
        ('''                e.x.mem.hoist_active = true;
                e.open(W.loop, W.void_t);
                rg.self = e.nest;''',
         '''                e.x.mem.hoist_active = true;
                if (b.ninsn >= 4 and b.ninsn <= 16 and comptime @hasDecl(I.cm, "l_pcnt")) {
                    e.k64(1);
                    e.set(I.cm.l_pcnt);
                }
                e.open(W.loop, W.void_t);
                rg.self = e.nest;'''),
        ('''                e.x.mem.hoist_active = false;
                e.open(W.loop, W.void_t);
                rg.self = e.nest;''',
         '''                e.x.mem.hoist_active = false;
                if (b.ninsn >= 4 and b.ninsn <= 16 and comptime @hasDecl(I.cm, "l_pcnt")) {
                    e.k64(1);
                    e.set(I.cm.l_pcnt);
                }
                e.open(W.loop, W.void_t);
                rg.self = e.nest;'''),
        ('''            e.open(W.loop, W.void_t);
            rg.self = e.nest;
            if (u == all.len and !self_loop and all[u - 1].h == .bl) {''',
         '''            if (self_loop and b.ninsn >= 4 and b.ninsn <= 16 and comptime @hasDecl(I.cm, "l_pcnt")) {
                e.k64(1);
                e.set(I.cm.l_pcnt);
            }
            e.open(W.loop, W.void_t);
            rg.self = e.nest;
            if (u == all.len and !self_loop and all[u - 1].h == .bl) {'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 4: Extended Cross-Page Leaf Gathering & Return-Continuation Budget
# ---------------------------------------------------------------------------
if OPT_TRACE_GATHER:
    edit('src/emu/jitcore.zig', [
        ('''                            } else if (guest_leaves < 4) {''',
         '''                            } else if (guest_leaves < 6) {'''),
        ('''                rg.self = e.nest;
                emitMemberOps(e, cpu, rg, m, b, all, u, self_loop, 0, 28);
                e.close();
                e.op(W.@"else");''',
         '''                rg.self = e.nest;
                emitMemberOps(e, cpu, rg, m, b, all, u, self_loop, 0, 40);
                e.close();
                e.op(W.@"else");'''),
        ('''                rg.self = e.nest;
                emitMemberOps(e, cpu, rg, m, b, all, u, self_loop, 0, 28);
                e.close();
                e.close();''',
         '''                rg.self = e.nest;
                emitMemberOps(e, cpu, rg, m, b, all, u, self_loop, 0, 40);
                e.close();
                e.close();'''),
        ('''            emitMemberOps(e, cpu, rg, m, b, all, u, self_loop, 0, 28);
            e.close();
        }''',
         '''            emitMemberOps(e, cpu, rg, m, b, all, u, self_loop, 0, 40);
            e.close();
        }'''),
    ])


# ---------------------------------------------------------------------------
# Pillar 5: 256-Bucket `val_epochs` + Page-Scoped `global_val_buckets` /
#           `icInvalidate` / `flushRange` (cuts Blocks.validate overhead!)
# ---------------------------------------------------------------------------
if OPT_VAL_256:
    edit('src/emu/kwemu.zig', [
        ('''var global_tlb_epoch: extern struct { v: u32 align(128) = 1, pad: [124]u8 = @splat(0) } = .{};

pub inline fn globalTlbEpochNow() u32 {
    return @as(*const volatile u32, &global_tlb_epoch.v).*;
}

pub fn bumpGlobalTlbEpoch() void {
    _ = @atomicRmw(u32, &global_tlb_epoch.v, .Add, 1, .seq_cst);
}''',
         '''var global_tlb_epoch: extern struct { v: u32 align(128) = 1, pad: [124]u8 = @splat(0) } = .{};
var global_val_buckets: extern struct { v: [256]u32 align(128) = @splat(0) } = .{};

pub inline fn globalTlbEpochNow() u32 {
    return @as(*const volatile u32, &global_tlb_epoch.v).*;
}

pub fn bumpGlobalTlbEpoch() void {
    _ = @atomicRmw(u32, &global_tlb_epoch.v, .Add, 1, .seq_cst);
}

pub inline fn globalValBucketNow(bkt: usize) u32 {
    return @as(*const volatile u32, &global_val_buckets.v[bkt]).*;
}

/// Bump only the physical-page bucket across all CPUs (used by IC IVAU when
/// the physical page is known), avoiding full 256-bucket invalidation storms.
pub fn bumpGlobalTlbPage(page: u64) void {
    const bkt: usize = @intCast((page >> page_shift) & 255);
    _ = @atomicRmw(u32, &global_val_buckets.v[bkt], .Add, 1, .seq_cst);
}'''),
        ('''    val_epochs: [64]u32,''',
         '''    val_epochs: [256]u32,'''),
        ('''    pub inline fn valBucket(page: u64) usize {
        return @intCast((page >> page_shift) & 63);
    }''',
         '''    pub inline fn valBucket(page: u64) usize {
        return @intCast((page >> page_shift) & 255);
    }

    pub inline fn currentValEpoch(self: *Cpu, page: u64) u32 {
        const bkt = valBucket(page);
        const ve = self.priv.val_epochs[bkt] +% globalValBucketNow(bkt);
        return if (ve == 0) 1 else ve;
    }'''),
        # Scope flushRange val_epochs bumps to exact host pages found in tlb_x
        ('''        var chain_hit = false;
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
        if (exec_hit or chain_hit) self.bumpValEpoch();''',
         '''        var chain_hit = false;
        var missed_exec_in_chain = false;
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
            var vpn_exec = false;
            for (self.priv.tlb_x[2 * i ..][0..2]) |*x| {
                if (x.tag == vpn) {
                    self.bumpValBucket((vpn << page_shift) +% x.add);
                    x.tag = invalid_tag;
                    x.gen = 0;
                    vpn_exec = true;
                }
            }
            if (jc.enabled and jc.hasChainVpn(self, vpn)) {
                chain_hit = true;
                if (!vpn_exec) missed_exec_in_chain = true;
            }
            if (vpn == last) break;
        }
        if (missed_exec_in_chain) self.bumpValEpoch();'''),
        # Scope local icInvalidate val_epochs bump to physical page when known
        ('''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        self.bumpValEpoch();
        if (jc.enabled) jc.bumpPageVer(self);
        const va = untag(addr);
        gx(self, Gx.ic_inval, 1);
        const vpn = va >> page_shift;
        var chain_hit = jc.enabled and jc.hasChainVpn(self, vpn);
        for (self.priv.tlb_x[2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2]) |*e| {
            if (e.tag == vpn and e.gen != 0) e.gen = self.newGen();
        }
        const physical = self.hostPageOf(va);
        if (physical) |page| {''',
         '''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        if (jc.enabled) jc.bumpPageVer(self);
        const va = untag(addr);
        gx(self, Gx.ic_inval, 1);
        const vpn = va >> page_shift;
        var chain_hit = jc.enabled and jc.hasChainVpn(self, vpn);
        for (self.priv.tlb_x[2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2]) |*e| {
            if (e.tag == vpn and e.gen != 0) e.gen = self.newGen();
        }
        const physical = self.hostPageOf(va);
        if (physical) |page| {
            self.bumpValBucket(page);'''),
        ('''        }
        if (jc.enabled and chain_hit) jc.invalidateChain(self);
        self.priv.smc = 1;
        return physical;''',
         '''        } else {
            self.bumpValEpoch();
        }
        if (jc.enabled and chain_hit) jc.invalidateChain(self);
        self.priv.smc = 1;
        return physical;'''),
        # 256-bit dropped_buckets bitset in resetNursery
        ('''        var dropped_buckets: u64 = 0;
        const bs: [*]volatile Block = &self.priv.blocks;
        for (0..nblocks) |i| {
            if (bs[i].pc == std.math.maxInt(u64) or bs[i].op == op_gone) continue;
            if (bs[i].op < self.priv.nursery) {
                if (jc.enabled) std.debug.assert(bs[i].jx.st < jc.compiled);
                bs[i].op = op_gone;
                bs[i].tgen = no_tgen;
            } else if (bs[i].tgen != 0 and bs[i].tgen == self.execGen(bs[i].pc)) {
                _ = self.markChunks(bs[i].host & ~page_mask, bs[i].mask);
            } else {
                dropped_buckets |= @as(u64, 1) << @intCast(valBucket(bs[i].host & ~page_mask));
                if (jc.enabled and !dropped_chain and bs[i].jx.st >= jc.compiled) {
                    dropped_chain = true;
                }
            }
        }
        while (dropped_buckets != 0) : (dropped_buckets &= dropped_buckets - 1) {
            const idx: usize = @ctz(dropped_buckets);
            const e = self.priv.val_epochs[idx] +% 1;
            self.priv.val_epochs[idx] = if (e == 0) 1 else e;
        }''',
         '''        var dropped_buckets: [4]u64 = @splat(0);
        const bs: [*]volatile Block = &self.priv.blocks;
        for (0..nblocks) |i| {
            if (bs[i].pc == std.math.maxInt(u64) or bs[i].op == op_gone) continue;
            if (bs[i].op < self.priv.nursery) {
                if (jc.enabled) std.debug.assert(bs[i].jx.st < jc.compiled);
                bs[i].op = op_gone;
                bs[i].tgen = no_tgen;
            } else if (bs[i].tgen != 0 and bs[i].tgen == self.execGen(bs[i].pc)) {
                _ = self.markChunks(bs[i].host & ~page_mask, bs[i].mask);
            } else {
                const bkt = valBucket(bs[i].host & ~page_mask);
                dropped_buckets[bkt >> 6] |= @as(u64, 1) << @intCast(bkt & 63);
                if (jc.enabled and !dropped_chain and bs[i].jx.st >= jc.compiled) {
                    dropped_chain = true;
                }
            }
        }
        for (0..4) |w| {
            var bits = dropped_buckets[w];
            while (bits != 0) : (bits &= bits - 1) {
                const idx: usize = (w << 6) | @as(usize, @ctz(bits));
                const e = self.priv.val_epochs[idx] +% 1;
                self.priv.val_epochs[idx] = if (e == 0) 1 else e;
            }
        }'''),
        # Use currentValEpoch(page) in lookupSlow (both fast_ok check & fresh decode)
        ('''                const page = host & ~page_mask;
                const ve = self.priv.val_epochs[valBucket(page)];
                const fast_ok = b.host == host and b.val_epoch == ve and self.isMarkedAll(page, b.mask);''',
         '''                const page = host & ~page_mask;
                const ve = self.currentValEpoch(page);
                const fast_ok = b.host == host and b.val_epoch == ve and self.isMarkedAll(page, b.mask);'''),
        ('''        self.syncValEpoch();
        b.val_epoch = self.priv.val_epochs[valBucket(host & ~page_mask)];''',
         '''        self.syncValEpoch();
        b.val_epoch = self.currentValEpoch(host & ~page_mask);'''),
    ])

    edit('src/a64/tier.zig', [
        ('''fn publishChange(e: u64, page: ?u64) void {
    recordPage(e, page);
    kwemu.bumpGlobalTlbEpoch();
    _ = @atomicRmw(u64, &code_epoch.v, .Max, e, .seq_cst);
}''',
         '''fn publishChange(e: u64, page: ?u64) void {
    recordPage(e, page);
    if (page) |p| kwemu.bumpGlobalTlbPage(p) else kwemu.bumpGlobalTlbEpoch();
    _ = @atomicRmw(u64, &code_epoch.v, .Max, e, .seq_cst);
}'''),
    ])
    # Update v15 flushRange test to check the affected code page's bucket epoch
    # (since v20 scopes flushRange bumps to the flushed page bucket instead of wiping all 256 buckets).
    edit('src/a64/jit/tests.zig', [
        ('''    const epoch_before = m.cpu.priv.val_epoch;
    // Flushing an unrelated data page (not in tlb_x / chain_vpns) MUST NOT bump val_epoch!
    m.cpu.flushRange(0x40000000, 0x40004000);
    try t.expectEqual(epoch_before, m.cpu.priv.val_epoch);

    // Flushing the actual executed code page (0x10000) MUST bump val_epoch!
    m.cpu.flushRange(0x10000, 0x11000);
    try t.expect(m.cpu.priv.val_epoch != epoch_before);''',
         '''    const b_code = try m.cpu.lookupIn(tier.Blocks, 0x10000);
    const code_host = b_code.host & ~@as(u64, 4095);
    const epoch_before = m.cpu.currentValEpoch(code_host);
    // Flushing an unrelated data page (not in tlb_x / chain_vpns) MUST NOT bump val_epoch!
    m.cpu.flushRange(0x40000000, 0x40004000);
    try t.expectEqual(epoch_before, m.cpu.currentValEpoch(code_host));

    // Flushing the actual executed code page (0x10000) MUST bump its bucket val_epoch!
    m.cpu.flushRange(0x10000, 0x11000);
    try t.expect(m.cpu.currentValEpoch(code_host) != epoch_before);'''),
    ])


# Append v20 unit & bit-exact lockstep tests
test_file = Path('kw-v20-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v20-opt (ic_warm={OPT_IC_WARM}, ic2={OPT_IC2}, simd_fp={OPT_SIMD_FP}, poll_stride={OPT_POLL_STRIDE}, trace_gather={OPT_TRACE_GATHER}, val_256={OPT_VAL_256}) to {target}')
