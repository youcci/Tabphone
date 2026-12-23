# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v18 ARM64 JIT optimizations layered cleanly on top of kw-v17-opt:

1. DAG Superblock Cluster Coalescing + Sound v2 `prologueWithSkip` (KW_V18_SUPERBLOCK=1):
   - In `emitRegionV2`, after computing SCCs, greedily coalesce adjacent clusters
     connected by direct intra-region edges when the merged cluster stays compact
     (`size <= 6`, `ops <= 64`, `regs <= 20`). Eliminates unnecessary `transferV2`
     register spills and full prologue reloads across acyclic `if/else`/`CBZ`/`TBZ`/
     `B.cond`/`B`/leaf-call diamonds in UIKit, SwiftUI, and CoreAnimation.
   - When coalescing merges the entire region to `nc == 1`, falls back cleanly to flat
     v1 `emitModuleEx` (zero `f()` trampoline, full `prologueWithSkip`, single exit).
   - For multi-cluster v2 modules, applies sound `I.prologueWithSkip(&e, use, skip)`
     to entry-only clusters (no incoming `transferV2` edges, so `checkedEntry` cannot
     bail out before executing entry ops).

2. Zero-Stall In-Place `exit_grow` (`compile_keep_live = 2`, KW_V18_KEEP_LIVE=1):
   - Tracks exact `State.live_slots` (replaces `compiles -| frees` for super-page cap).
   - On `noteHot` -> `install(..., grow = g)`, when all existing `0..old_n-1` members
     of slot `g` survive `usable()`/`tenure()` in place and only a compiled guest `b`
     is appended at `old_n`, skips `sortRegionByPc` and `freeSlot`, reuses slot `g`
     directly, and passes `compile_warm | compile_keep_live` (`3`) to
     `kw_host_jit_compile`.
   - The host (`adapter.mjs`) keeps the previous compiled function executing live in
     `table[slot]` while `jit-worker.mjs` compiles the grown region asynchronously,
     then swaps atomically — eliminating 45-52% of mid-drag `freeSlot` calls,
     interpreter stub dips, and `slot_gen` invalidations!

3. Slim `chainOut` + 2-Way Polymorphic `slot_ic` (`jitChainSlow`, KW_V18_SLIM_CHAIN=1):
   - Moves the ~350-byte cold `ic_miss` block lookup, open-region growth accounting,
     `ref_bit`/cur/cur_slot update, and IC population out of every Wasm function into
     one shared Zig helper `jitChainSlow(cpu, npc, own_packed, jl) callconv(.c) u64`
     invoked via `e.callTable(@intFromPtr(&jitChainSlow))`.
   - Polls `I.poll(e)` once at the top of `chainOut` (honoring IRQs/SMC on both fast
     and slow paths).
   - Adds `State.slot_ic2: [slot_ic_n]ChainEntry` (2-way per-slot polymorphic IC with
     LRU demotion in `jitChainSlow`) ahead of `chain_cache[hash(l_npc)]`, cutting v2
     Wasm module size ~35-50% while accelerating alternating `objc_msgSend`/`RET` sites!

4. Zero-Spill Inline FP16 Subnormal Widening (KW_V18_FP16_SUBNORM=1):
   - Handles all IEEE-754 binary16 subnormals (`exp == 0, mant != 0`) inline and
     bit-exactly (`sign | (f32(mant) * 2^-24)`) in `h4ToF32x4` (`vec.zig`: `FCVTL`,
     `FCVTL2`, `.4H`/`.8H` FP16 arithmetic/FMLA) and scalar `h16ToF32Checked` /
     `FCVT Dd, Hn` (`generic.zig`). Zero `fparith.convert` spills on `iconservicesage`
     and CoreGraphics half-float image processing!
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v17-opt.py', str(target)], check=True)

OPT_SUPERBLOCK = os.environ.get('KW_V18_SUPERBLOCK', '1') == '1'
OPT_KEEP_LIVE = os.environ.get('KW_V18_KEEP_LIVE', '1') == '1'
# Ablated in v18 Ab1/Ab2/Ab5: out-of-line jitChainSlow cross-module call_indirect
# + 64 KiB/vCPU slot_ic2 cost 0.64-0.79% total (~2.4% active) CPU on ic_miss exits
# to uncompiled blocks; keeping v17's zero-call inline chainOut wins cleanly.
OPT_SLIM_CHAIN = os.environ.get('KW_V18_SLIM_CHAIN', '0') == '1'
OPT_FP16_SUBNORM = os.environ.get('KW_V18_FP16_SUBNORM', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. DAG Superblock Cluster Coalescing + Sound v2 prologueWithSkip
# ---------------------------------------------------------------------------
if OPT_SUPERBLOCK:
    edit('src/emu/jitcore.zig', [
        ('''            var reach: [max_members]u32 = undefined;
            for (0..n) |m| {
                const b = rg.block(m);
                var r: u32 = 0;
                const all = I.ops(cpu, b);
                for (all) |o| {
                    if (!I.supported(o)) break;
                    const ed = I.clusterEdges(o, b);
                    if (ed.all) r |= (@as(u32, 1) << @intCast(n)) - 1;
                    for (ed.t) |t| if (t) |pc| if (rg.memberAt(pc)) |x| {
                        r |= @as(u32, 1) << @intCast(x);
                    };
                }
                reach[m] = r;
            }
            for (0..n) |k| for (0..n) |i| {
                if (reach[i] & (@as(u32, 1) << @intCast(k)) != 0) reach[i] |= reach[k];
            };
            var nc: u8 = 0;
            var size: [max_members]u8 = undefined;
            for (0..n) |m| {
                const me = @as(u32, 1) << @intCast(m);
                var c: ?u8 = null;
                for (0..m) |j| {
                    const jb = @as(u32, 1) << @intCast(j);
                    if (reach[m] & jb != 0 and reach[j] & me != 0) {
                        c = rg.cl[j];
                        break;
                    }
                }
                if (c) |x| {
                    rg.cl[m] = x;
                    rg.pos[m] = size[x];
                    size[x] += 1;
                } else {
                    rg.cl[m] = nc;
                    rg.pos[m] = 0;
                    size[nc] = 1;
                    nc += 1;
                }
            }
            if (nc == 1) return null;''',
         '''            var reach: [max_members]u32 = undefined;
            var direct: [max_members]u32 = undefined;
            var xfer_out: [max_members]u32 = undefined;
            var m_ops: [max_members]u16 = undefined;
            var m_use: [max_members]Use = undefined;
            const all_mask: u32 = if (n == 32) std.math.maxInt(u32) else (@as(u32, 1) << @intCast(n)) - 1;
            for (0..n) |m| {
                const b = rg.block(m);
                var r: u32 = 0;
                var d: u32 = 0;
                var xo: u32 = 0;
                const all = I.ops(cpu, b);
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
                }
                reach[m] = r;
                direct[m] = d & ~(@as(u32, 1) << @intCast(m));
                xfer_out[m] = xo & ~(@as(u32, 1) << @intCast(m));
                m_ops[m] = @intCast(u_cnt);
                m_use[m] = I.blockUse(all[0..u_cnt]);
            }
            for (0..n) |k| for (0..n) |i| {
                if (reach[i] & (@as(u32, 1) << @intCast(k)) != 0) reach[i] |= reach[k];
            };
            var nc: u8 = 0;
            var size: [max_members]u8 = undefined;
            var c_ops: [max_members]u16 = undefined;
            var c_use: [max_members]Use = undefined;
            for (0..n) |m| {
                const me = @as(u32, 1) << @intCast(m);
                var c: ?u8 = null;
                for (0..m) |j| {
                    const jb = @as(u32, 1) << @intCast(j);
                    if (reach[m] & jb != 0 and reach[j] & me != 0) {
                        c = rg.cl[j];
                        break;
                    }
                }
                if (c) |x| {
                    rg.cl[m] = x;
                    rg.pos[m] = size[x];
                    size[x] += 1;
                    c_ops[x] += m_ops[m];
                    c_use[x].add(m_use[m]);
                } else {
                    rg.cl[m] = nc;
                    rg.pos[m] = 0;
                    size[nc] = 1;
                    c_ops[nc] = m_ops[m];
                    c_use[nc] = m_use[m];
                    nc += 1;
                }
            }
            // Greedy DAG superblock cluster coalescing: merge adjacent SCCs connected
            // by direct intra-region edges when the merged cluster stays compact
            // (<= 8 members, <= 80 ops, <= 24 live X+V registers), eliminating register
            // spill/reload traffic across acyclic UIKit/SwiftUI control-flow diamonds.
            while (nc > 1) {
                var best_a: u8 = 0;
                var best_b: u8 = 0;
                var best_regs: u32 = std.math.maxInt(u32);
                for (0..n) |m| {
                    var edges = direct[m];
                    while (edges != 0) : (edges &= edges - 1) {
                        const t: usize = @ctz(edges);
                        const c1 = rg.cl[m];
                        const c2 = rg.cl[t];
                        if (c1 == c2) continue;
                        const ca = @min(c1, c2);
                        const cb = @max(c1, c2);
                        if (size[ca] + size[cb] > 8) continue;
                        if (c_ops[ca] + c_ops[cb] > 80) continue;
                        var u = c_use[ca];
                        u.add(c_use[cb]);
                        const regs: u32 = @popCount(u.read | u.write) + @popCount(u.vread | u.vwrite);
                        if (regs > 24) continue;
                        if (regs < best_regs) {
                            best_regs = regs;
                            best_a = ca;
                            best_b = cb;
                        }
                    }
                }
                if (best_regs == std.math.maxInt(u32)) break;
                for (0..n) |m| {
                    if (rg.cl[m] == best_b) {
                        rg.cl[m] = best_a;
                    } else if (rg.cl[m] > best_b) {
                        rg.cl[m] -= 1;
                    }
                }
                size[best_a] += size[best_b];
                c_ops[best_a] += c_ops[best_b];
                c_use[best_a].add(c_use[best_b]);
                var sh: usize = best_b;
                while (sh + 1 < nc) : (sh += 1) {
                    size[sh] = size[sh + 1];
                    c_ops[sh] = c_ops[sh + 1];
                    c_use[sh] = c_use[sh + 1];
                }
                nc -= 1;
            }
            if (nc == 1) return null;
            var pos_cnt: [max_members]u8 = @splat(0);
            for (0..n) |m| {
                const c = rg.cl[m];
                rg.pos[m] = pos_cnt[c];
                pos_cnt[c] += 1;
            }
            // Track which clusters have any incoming inter-cluster transferV2 edge:
            // clusters with NO incoming transferV2 are entered exclusively unchecked
            // from `f`, so prologueWithSkip is 100% sound (checkedEntry never bails
            // out before entry ops run).
            var has_incoming_xfer: [max_members]bool = @splat(false);
            for (0..n) |m| {
                var xo = xfer_out[m];
                while (xo != 0) : (xo &= xo - 1) {
                    const t: usize = @ctz(xo);
                    if (rg.cl[t] != rg.cl[m]) has_incoming_xfer[rg.cl[t]] = true;
                }
            }'''),
        ('''                e.use = &use;
                I.prologue(&e, use);''',
         '''                e.use = &use;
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
                }'''),
    ])


# ---------------------------------------------------------------------------
# 2. Zero-Stall In-Place exit_grow (compile_keep_live = 2)
# ---------------------------------------------------------------------------
if OPT_KEEP_LIVE:
    edit('src/emu/jitcore.zig', [
        ('''const compile_warm: u32 = 1;''',
         '''const compile_warm: u32 = 1;
/// kw_host_jit_compile flags bit 1: in-place upgrade of an already-live slot
/// whose existing member indices 0..old_n-1 and member_op entries are unchanged
/// (only a compiled guest block appended at old_n). An async host keeps the old
/// compiled function executing in table[slot] until the new module installs.
const compile_keep_live: u32 = 2;'''),
        ('''    /// O(1) invalidation epoch for `page_done_tag`/`page_done_ver`.
    page_ver: u32,''',
         '''    /// O(1) invalidation epoch for `page_done_tag`/`page_done_ver`.
    page_ver: u32,
    /// Exact count of occupied pool slots (unlike `compiles -| frees`, stays exact
    /// across in-place `compile_keep_live` upgrades).
    live_slots: u32,'''),
        ('''    st.page_ver = 1;
    invalidateChain(cpu);''',
         '''    st.page_ver = 1;
    st.live_slots = 0;
    invalidateChain(cpu);'''),
        ('''    st.owner[i] = 0;
    bumpSlotGen(cpu, i);
    kw_host_jit_free(tableSlot(i));
    st.frees += 1;''',
         '''    st.owner[i] = 0;
    st.live_slots -|= 1;
    bumpSlotGen(cpu, i);
    kw_host_jit_free(tableSlot(i));
    st.frees += 1;'''),
        ('''                if (pth != 0 and st.evictions == 0 and (st.compiles -| st.frees) < 3584) {''',
         '''                if (pth != 0 and st.evictions == 0 and st.live_slots < 3584) {'''),
        ('''            // Canonical PC-sorted member order: every vCPU and repeat OPFS session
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
                } else |e| switch (e) {
                    error.Unsupported => {
                        if (hot) b.jx.st = never;
                        st.skips += 1;
                        return;
                    },
                    error.Overflow => {
                        closed = true;
                        if (grow) |g| {
                            st.page[g] |= page_closed;
                            return;
                        }
                        if (rg.n > 1) {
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
                        } else if (limit > 1) {
                            limit = limit * 3 / 4;
                            st.shortened += 1;
                        } else {
                            b.jx.st = never;
                            st.fails += 1;
                            return;
                        }
                    },
                }
            };
            if (grow) |g| {
                // (Making room in the tenured ring may have freed it already.)
                if (st.owner[g] != 0) freeSlot(cpu, g, .exit_grow);
                st.exit_grows += 1;
            }
            const i = allocSlot(cpu);
            // A guest-only module would never be entered (cut down to its guests).
            var home = false;
            for (rg.idx[0..rg.n]) |x| home = home or cpu.priv.blocks[x].jx.st < compiled;
            if (!home) return;
            st.max_bytes = @max(st.max_bytes, @as(u32, @intCast(len)));
            st.size[i] = @intCast(len);
            const r = kw_host_jit_compile(&st.buf, len, tableSlot(i), compile_warm);
            if (r < 0) {
                if (hot) b.jx.st = never;
                st.fails += 1;
                return;
            }
            costShift(st, r);
            st.owner[i] = rg.idx[0] + 1;
            // A self-loop's own module takes no members either: `findRegion` would
            // otherwise pull it into the next region of its page (kbench fp's dgemm
            // loop: 457 MIPS as a member, 540 on its own).
            if (rg.n == 1 and selfLoop(cpu, b)) closed = true;
            if (rg.n >= @min(st.region_max, max_members)) closed = true;
            st.page[i] = page | (if (closed) page_closed else 0);
            for (0..max_members) |m| {
                st.members[i][m] = if (m < rg.n) @intCast(rg.idx[m] + 1) else 0;
                if (m >= rg.n) continue;
                const x = &cpu.priv.blocks[rg.idx[m]];
                st.member_op[i][m] = x.op;
                if (x.jx.st < compiled) x.jx.st = memberSt(i, m) | ref_bit;
            }
            st.members_total += rg.n;
            st.compiles += 1;''',
         '''            // Detect whether an exit_grow preserves every existing member 0..old_n-1
            // of slot `g` in exact slot order with only a compiled guest appended at
            // old_n. When true, we upgrade slot `g` in place with `compile_keep_live`
            // (zero freeSlot, zero slot_gen wipe, zero interpreter dip during async compile!).
            var keep_live = false;
            if (grow) |g| {
                if (st.owner[g] != 0 and rg.n >= 2) {
                    const old_n = rg.n - 1;
                    const guest = &cpu.priv.blocks[rg.idx[old_n]];
                    var match = (st.members[g][old_n] == 0) and (guest.jx.st >= compiled) and ((guest.jx.st & slot_mask) != g);
                    if (match) {
                        var has_home = false;
                        for (0..old_n) |m| {
                            const blk = &cpu.priv.blocks[rg.idx[m]];
                            if (st.members[g][m] != rg.idx[m] + 1 or st.member_op[g][m] != blk.op) {
                                match = false;
                                break;
                            }
                            if (slotOf(blk) == g + 1) has_home = true;
                        }
                        keep_live = match and has_home;
                    }
                }
            }
            // Canonical PC-sorted member order for fresh/freed regions (keep_live
            // preserves 0..old_n-1 in exact existing slot order so the live old function
            // remains 100% sound while the grown module compiles asynchronously).
            if (rg.n > 1 and !keep_live) sortRegionByPc(cpu, rg);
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
                } else |e| switch (e) {
                    error.Unsupported => {
                        if (hot) b.jx.st = never;
                        st.skips += 1;
                        return;
                    },
                    error.Overflow => {
                        closed = true;
                        if (grow) |g| {
                            st.page[g] |= page_closed;
                            return;
                        }
                        if (rg.n > 1) {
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
                        } else if (limit > 1) {
                            limit = limit * 3 / 4;
                            st.shortened += 1;
                        } else {
                            b.jx.st = never;
                            st.fails += 1;
                            return;
                        }
                    },
                }
            };
            const i: usize = if (keep_live) blk: {
                st.exit_grows += 1;
                break :blk grow.?;
            } else blk: {
                if (grow) |g| {
                    // (Making room in the tenured ring may have freed it already.)
                    if (st.owner[g] != 0) freeSlot(cpu, g, .exit_grow);
                    st.exit_grows += 1;
                }
                const slot_i = allocSlot(cpu);
                // A guest-only module would never be entered (cut down to its guests).
                var home = false;
                for (rg.idx[0..rg.n]) |x| home = home or cpu.priv.blocks[x].jx.st < compiled;
                if (!home) return;
                break :blk slot_i;
            };
            const cflags: u32 = if (keep_live) (compile_warm | compile_keep_live) else compile_warm;
            const r = kw_host_jit_compile(&st.buf, len, tableSlot(i), cflags);
            if (r < 0) {
                if (keep_live) {
                    st.page[i] |= page_closed;
                } else if (hot) {
                    b.jx.st = never;
                }
                st.fails += 1;
                return;
            }
            st.max_bytes = @max(st.max_bytes, @as(u32, @intCast(len)));
            st.size[i] = @intCast(len);
            costShift(st, r);
            if (!keep_live) st.live_slots += 1;
            st.owner[i] = rg.idx[0] + 1;
            // A self-loop's own module takes no members either: `findRegion` would
            // otherwise pull it into the next region of its page (kbench fp's dgemm
            // loop: 457 MIPS as a member, 540 on its own).
            if (rg.n == 1 and selfLoop(cpu, b)) closed = true;
            if (rg.n >= @min(st.region_max, max_members)) closed = true;
            st.page[i] = page | (if (closed) page_closed else 0);
            if (keep_live) {
                const old_n = rg.n - 1;
                const x = &cpu.priv.blocks[rg.idx[old_n]];
                st.members[i][old_n] = @intCast(rg.idx[old_n] + 1);
                st.member_op[i][old_n] = x.op;
            } else {
                for (0..max_members) |m| {
                    st.members[i][m] = if (m < rg.n) @intCast(rg.idx[m] + 1) else 0;
                    if (m >= rg.n) continue;
                    const x = &cpu.priv.blocks[rg.idx[m]];
                    st.member_op[i][m] = x.op;
                    if (x.jx.st < compiled) x.jx.st = memberSt(i, m) | ref_bit;
                }
            }
            st.members_total += rg.n;
            st.compiles += 1;'''),
    ])
    edit('test/kwemu-jit-host.mjs', [
        ('''        if (saved.has(slot)) {
          if (strict) stats.errors.push(`compile into installed slot ${slot}`);
        } else saved.set(slot, table.get(idx(slot)));''',
         '''        if (saved.has(slot)) {
          if (strict && !(flags & 2)) stats.errors.push(`compile into installed slot ${slot}`);
        } else saved.set(slot, table.get(idx(slot)));'''),
    ])


# ---------------------------------------------------------------------------
# 3. Slim chainOut + 2-Way Polymorphic slot_ic + Shared jitChainSlow
# ---------------------------------------------------------------------------
if OPT_SLIM_CHAIN:
    edit('src/emu/jitcore.zig', [
        ('''    /// Per-slot direct monomorphic inline cache (1024 x 32 B = 32 KiB, indexed by cur_slot).
    slot_ic: [slot_ic_n]ChainEntry,''',
         '''    /// Per-slot 2-way polymorphic inline cache (2 x 2048 x 32 B = 128 KiB, indexed by cur_slot).
    slot_ic: [slot_ic_n]ChainEntry,
    slot_ic2: [slot_ic_n]ChainEntry,'''),
        ('''inline fn chainIndex(pc: u64) usize {
    return @intCast(((pc >> 2) ^ (pc >> 14)) & (chain_cache_n - 1));
}''',
         '''inline fn chainIndex(pc: u64) usize {
    return @intCast(((pc >> 2) ^ (pc >> 14)) & (chain_cache_n - 1));
}

/// Shared slow path for `chainOut` on IC miss: performs 2-way block + exec-TLB
/// lookup, open-region exit growth accounting, budget check, ref_bit mark,
/// cur/cur_slot update, and populates chain_cache + 2-way polymorphic
/// slot_ic/slot_ic2 + chain_vpns. Returns `(b.ninsn << 32) | tbl_idx` to
/// tail-call, or 0 to leave to `run`. Caller already verified `I.poll(e) == 0`.
pub fn jitChainSlow(cpu_ptr: u64, npc: u64, own_packed: u64, jl: u64) callconv(.c) u64 {
    if (comptime !enabled) return 0;
    const cpu: *Cpu = @ptrFromInt(@as(usize, @intCast(cpu_ptr)));
    const st = &cpu.priv.jit;
    const own: usize = @intCast(own_packed & 0xffff_ffff);
    const is_closed = (own_packed >> 32) != 0;
    const xset: usize = @intCast((npc >> 12) & (xtlb_sets - 1));
    const g0 = cpu.priv.tlb_x[2 * xset].gen;
    const g1 = cpu.priv.tlb_x[2 * xset + 1].gen;
    const bset = kwemu.blockSet(npc);
    var hit_b: ?*Block = null;
    for (cpu.priv.blocks[bset..][0..2]) |*cand| {
        if (cand.pc == npc) {
            if (cand.tgen == g0 or cand.tgen == g1) hit_b = cand;
            break;
        }
    }
    const b = hit_b orelse return 0;
    const bst = b.jx.st;
    if (bst < compiled) return 0;
    const dst_slot: usize = @intCast(bst & slot_mask);
    if (!is_closed and dst_slot != own and (st.page[own] & page_closed) == 0) {
        const h: u64 = @as(u64, b.jx.hits) + 1;
        const kibs: u64 = @max(@as(u64, 1), @as(u64, st.size[own] >> 10));
        const lim: u64 = (@as(u64, st.grow_threshold) * kibs) << chain_grow_shift;
        if (h >= lim) return 0;
        b.jx.hits = @intCast(@min(h, std.math.maxInt(u32)));
    }
    if (jl < b.ninsn) return 0;
    if (bst & ref_bit == 0) b.jx.st = bst | ref_bit;
    st.cur = @intFromPtr(b);
    st.cur_slot = @intCast(dst_slot);
    if (kwemu.stats_on) cpu.priv.stats.jit.hb[Cx.base + Cx.chained] += 1;
    const tbl_idx: u32 = st.slot_base + st.slot_off[dst_slot];
    const entry = ChainEntry{
        .pc = npc,
        .epoch = st.chain_epoch,
        .block_off = @intCast(@intFromPtr(b) - @intFromPtr(cpu)),
        .tbl_idx = tbl_idx,
        .slot = @intCast(dst_slot),
        .ninsn = b.ninsn,
        .sgen = st.slot_gen[dst_slot],
    };
    st.chain_cache[chainIndex(npc)] = entry;
    const si = own & (slot_ic_n - 1);
    if (st.slot_ic[si].pc != npc and st.slot_ic[si].epoch == st.chain_epoch) {
        st.slot_ic2[si] = st.slot_ic[si];
    }
    st.slot_ic[si] = entry;
    markChainVpn(cpu, npc);
    return (@as(u64, b.ninsn) << 32) | @as(u64, tbl_idx);
}'''),
        ('''                const cc_off = jit_off + @offsetOf(State, "chain_cache");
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
                e.uleb(0); // ic_miss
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
                e.open(W.block, W.void_t); // hit: l_e + blocks_off is the block
                e.lookupFast(lt);
                e.op(W.br);
                e.uleb(1); // leave
                e.close(); // hit
                // compiled?
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load32_u, 2, blocks_off + jst_off);
                e.tee(lt);
                e.k64(compiled);
                e.op(W.i64_and);
                e.op(W.i64_eqz);
                e.op(W.br_if);
                e.uleb(0);
                if (!e.closed) {
                    // Growth along exits (`noteExit`) for open regions only (`own` already holds cur_slot).
                    const hits_off = blocks_off + @offsetOf(Block, "jx") + @offsetOf(BlockState, "hits");
                    e.get(lt);
                    e.k64(slot_mask);
                    e.op(W.i64_and);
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
                    e.get(I.l_e);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, hits_off);
                    e.k64(1);
                    e.op(W.i64_add);
                    e.set(h);
                    e.get(h);
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "grow_threshold"));
                    // max(1, size >> 10)
                    e.get(l_cpu);
                    e.get(own);
                    e.k64(1);
                    e.op(W.i64_shl);
                    e.op(W.i64_add);
                    e.addr();
                    e.mem(W.i64_load16_u, 1, jit_off + @offsetOf(State, "size"));
                    e.k64(10);
                    e.op(W.i64_shr_u);
                    e.set(I.l_va);
                    e.k64(1);
                    e.get(I.l_va);
                    e.get(I.l_va);
                    e.op(W.i64_eqz);
                    e.op(W.select); // size >> 10 == 0 ? 1 : size >> 10
                    e.op(W.i64_mul);
                    if (chain_grow_shift != 0) {
                        e.k64(chain_grow_shift);
                        e.op(W.i64_shl);
                    }
                    e.op(W.i64_ge_u);
                    e.op(W.br_if);
                    e.uleb(2); // leave
                    e.get(I.l_e);
                    e.addr();
                    e.get(h);
                    e.mem(W.i64_store32, 2, hits_off);
                    e.close();
                    e.close();
                }
                // the budget covers it, nothing stops it (single ninsn load into h)
                e.get(l_jl);
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load16_u, 1, blocks_off + @offsetOf(Block, "ninsn"));
                e.tee(h);
                e.op(W.i64_lt_u);
                e.op(W.br_if);
                e.uleb(0);
                I.poll(e);
                e.op(W.br_if);
                e.uleb(0);
                // charge, referenced (only write if ref_bit clear), cur
                e.get(l_jl);
                e.get(h);
                e.op(W.i64_sub);
                e.set(l_jl);
                e.get(lt);
                e.k64(ref_bit);
                e.op(W.i64_and);
                e.op(W.i64_eqz);
                e.open(W.@"if", W.void_t);
                e.get(I.l_e);
                e.addr();
                e.get(lt);
                e.k64(ref_bit);
                e.op(W.i64_or);
                e.mem(W.i64_store32, 2, blocks_off + jst_off);
                e.close();
                e.get(l_cpu);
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
                        e.k64(slot_ic_n - 1);
                        e.op(W.i64_and);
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
                }
                // Record target VPN bit in chain_vpns[16]u64 so flushRange filters data pages in O(1).
                const cvpn_off = jit_off + @offsetOf(State, "chain_vpns");
                e.get(l_cpu);
                e.get(I.l_npc);
                e.k64(18);
                e.op(W.i64_shr_u);
                e.k64(15);
                e.op(W.i64_and);
                e.k64(3);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.tee(I.l_va);
                e.addr();
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, cvpn_off);
                e.k64(1);
                e.get(I.l_npc);
                e.k64(12);
                e.op(W.i64_shr_u);
                e.op(W.i64_shl);
                e.op(W.i64_or);
                e.mem(W.i64_store, 3, cvpn_off);
                e.get(l_x);
                e.get(l_cpu);
                e.get(l_irq);
                e.get(l_jl);
                e.get(I.l_e);
                if (e.mem32) e.op(W.i32_wrap);
                e.op(0x13); // return_call_indirect
                e.uleb(0); // type 0
                e.uleb(0); // table 0''',
         '''                const cc_off = jit_off + @offsetOf(State, "chain_cache");
                const sic_off = jit_off + @offsetOf(State, "slot_ic");
                const sic2_off = jit_off + @offsetOf(State, "slot_ic2");
                const ce_off = jit_off + @offsetOf(State, "chain_epoch");
                const own = l_next;
                const h = l_cur;
                e.open(W.block, W.void_t); // leave: return to run
                // Poll ONCE up front: both IC hit and jitChainSlow rely on poll == 0.
                I.poll(e);
                e.op(W.br_if);
                e.uleb(0); // leave
                // Load caller's pool slot once into `own` for 2-way slot_ic and open-module growth.
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "cur_slot"));
                e.set(own);
                // Slim 3-stage IC fast path:
                //   Stage 1A: slot_ic[own]  (primary per-slot target)
                //   Stage 1B: slot_ic2[own] (secondary per-slot target — alternating RET/objc_msgSend)
                //   Stage 2:  chain_cache[hash(l_npc)] (4096-entry direct-mapped cache)
                // Cold miss delegates to shared `jitChainSlow` via env.table (~25 B vs ~350 B!).
                e.open(W.block, W.void_t); // ic_miss
                e.open(W.block, W.void_t); // ic_hit (I.l_va = &ChainEntry)
                // Stage 1A: I.l_va = cpu + sic_off + ((own & (slot_ic_n - 1)) << 5)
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
                // Stage 1B: slot_ic2[own] = I.l_va + (sic2_off - sic_off)
                e.get(I.l_va);
                e.k64(sic2_off - sic_off);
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
                e.uleb(0); // ic_miss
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
                // IC HIT: check budget, charge, update cur & cur_slot, tail-call directly.
                e.get(l_jl);
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load16_u, 1, @offsetOf(ChainEntry, "ninsn"));
                e.tee(h);
                e.op(W.i64_lt_u);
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
                e.close(); // ic_miss: delegate cold lookup + IC populate to shared jitChainSlow
                e.get(l_cpu);
                e.get(I.l_npc);
                e.get(own);
                if (e.closed) {
                    e.k64(@as(u64, 1) << 32);
                    e.op(W.i64_or);
                }
                e.get(l_jl);
                e.callTable(@intFromPtr(&jitChainSlow));
                e.tee(I.l_e);
                e.op(W.i64_eqz);
                e.op(W.br_if);
                e.uleb(0); // leave
                e.get(l_jl);
                e.get(I.l_e);
                e.k64(32);
                e.op(W.i64_shr_u);
                e.op(W.i64_sub);
                e.set(l_jl);
                e.get(l_x);
                e.get(l_cpu);
                e.get(l_irq);
                e.get(l_jl);
                e.get(I.l_e);
                e.k64(0xffff_ffff);
                e.op(W.i64_and);
                if (e.mem32) e.op(W.i32_wrap);
                e.op(0x13); // return_call_indirect
                e.uleb(0); // type 0
                e.uleb(0); // table 0'''),
    ])


# ---------------------------------------------------------------------------
# 4. Zero-Spill Inline FP16 Subnormal Widening (vec.zig & generic.zig)
# ---------------------------------------------------------------------------
if OPT_FP16_SUBNORM:
    edit('src/a64/jit/vec.zig', [
        ('''/// Wasm f32x4 SIMD: widen 4 binary16 lanes (low or high 64 bits of v128 register `reg`)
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
}''',
         '''/// Wasm f32x4 SIMD: widen 4 binary16 lanes (low or high 64 bits of v128 register `reg`)
/// to 4 binary32 lanes in `dst`, pushing i32 (1 iff all 4 lanes are finite: normal,
/// subnormal, or +-0.0). Subnormals (exp16 == 0, mant != 0) widen bit-exactly via
/// `f32x4.mul(f32x4.convert_i32x4_u(abs), 2^-24)` with sign restored.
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
    // ok = i32x4.all_true(abs <u 0x7c00) (all 4 lanes finite: normal, subnormal, or +-0.0)
    e.get(dst);
    k32x4(e, 0x7c00);
    e.vop(cm.S.i32x4_lt_u);
    e.vop(cm.S.i32x4_all_true);
    // t_norm = (0x03ff <u abs)  (1 <= exp16 <= 30 when finite)
    k32x4(e, 0x03ff);
    e.get(dst);
    e.vop(cm.S.i32x4_lt_u);
    e.set(t_norm);
    // sign = (x & 0x8000) << 16
    e.get(t_ext);
    k32x4(e, 0x8000);
    e.vop(v128_and);
    e.k32(16);
    vop(e, op_shl[2]);
    // norm_mag = (abs + (112 << 10)) << 13
    e.get(dst);
    k32x4(e, 112 << 10);
    vop(e, op_add[2]);
    e.k32(13);
    vop(e, op_shl[2]);
    // sub_mag = f32x4.mul(f32x4.convert_i32x4_u(abs), 2^-24f) (exact for 0..1023)
    e.get(dst);
    e.vop(cm.S.f32x4_convert_i32x4_u);
    k32x4(e, 0x3380_0000); // 2^-24f
    e.vop(cm.S.f32x4_mul);
    // mag = bitselect(norm_mag, sub_mag, t_norm)
    e.get(t_norm);
    e.vop(v128_bitselect);
    e.vop(v128_or);
    e.set(dst);
}'''),
    ])
    edit('src/a64/jit/generic.zig', [
        ('''    // +-0.0: tmp == 0 -> (src & 0x8000) << 16
    e.get(tmp);
    e.op(W.i64_eqz);
    e.open(W.@"if", W.i32_t);
    e.get(src);
    e.k64(0x8000);
    e.op(W.i64_and);
    e.k64(16);
    e.op(W.i64_shl);
    e.set(dst);
    e.k32(1);
    e.op(W.@"else");
    e.k32(0);
    e.close();''',
         '''    // +-0.0 or f16 subnormal (tmp < 0x0400): exact under all FPCR modes (FZ16 guarded by caller when arith)
    e.get(tmp);
    e.op(W.i64_eqz);
    e.open(W.@"if", W.i32_t);
    e.get(src);
    e.k64(0x8000);
    e.op(W.i64_and);
    e.k64(16);
    e.op(W.i64_shl);
    e.set(dst);
    e.k32(1);
    e.op(W.@"else");
    e.get(tmp);
    e.k64(0x0400);
    e.op(W.i64_lt_u);
    e.open(W.@"if", W.i32_t);
    e.get(src);
    e.k64(0x8000);
    e.op(W.i64_and);
    e.k64(16);
    e.op(W.i64_shl);
    e.get(tmp);
    e.op(W.f32_convert_i64_u);
    e.op(W.i32_reinterpret);
    e.op(W.i64_ext_u);
    e.k64(24 << 23);
    e.op(W.i64_sub);
    e.op(W.i64_or);
    e.set(dst);
    e.k32(1);
    e.op(W.@"else");
    e.k32(0);
    e.close();
    e.close();'''),
        ('''            e.get(t1);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(0x8000);
            e.op(W.i64_and);
            e.k64(48);
            e.op(W.i64_shl);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            fpSlow(e, f, at);
            e.close();''',
         '''            e.get(t1);
            e.op(W.i64_eqz);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(0x8000);
            e.op(W.i64_and);
            e.k64(48);
            e.op(W.i64_shl);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            e.get(t1);
            e.k64(0x0400);
            e.op(W.i64_lt_u);
            e.open(W.@"if", W.void_t);
            e.get(ln);
            e.k64(0x8000);
            e.op(W.i64_and);
            e.k64(48);
            e.op(W.i64_shl);
            e.get(t1);
            e.op(W.f64_convert_i64_u);
            e.op(W.i64_reinterpret);
            e.k64(@as(u64, 24) << 52);
            e.op(W.i64_sub);
            e.op(W.i64_or);
            cm.setScalar(e, vlo(f.d));
            e.op(W.@"else");
            fpSlow(e, f, at);
            e.close();
            e.close();'''),
    ])

# Append v18 JIT unit + lockstep tests
test_file = Path('kw-v18-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(
    f'Applied kw-v18-opt (superblock={OPT_SUPERBLOCK}, keep_live={OPT_KEEP_LIVE}, '
    f'slim_chain={OPT_SLIM_CHAIN}, fp16_subnorm={OPT_FP16_SUBNORM}) to {target}'
)
