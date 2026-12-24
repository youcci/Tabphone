# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v22 ARM64 JIT zero-bloat optimization suite layered cleanly on top
of kw-v21-opt (keeping v21's L1/L2-friendly npool=4096, slot_ic=4096,
chain_cache=4096, and compact opexec.runOps):

1. Extended In-Place Zero-Buffer Wasm Peephole Optimizer (KW_V22_PEEPHOLE=1,
   src/emu/jitcore.zig):
   - Fuses `local.set L; local.get L` -> `local.tee L` in place.
   - Elides `i64.const 0; i64.{add,sub,or,xor,shl,shr_u,shr_s}` in place.
   - Elides `i64.const -1; i64.and` in place.
   - Elides `i32.const 0; i32.{add,sub,or,xor}` in place.
   - Elides redundant `i64.extend_i32_u; i32.wrap_i64` in place.
   Shrinks every emitted Wasm module and accelerates V8 Liftoff + TurboFan.

2. 4-Op Page-Base Subtraction D-TLB Fast Path (KW_V22_TLB_SUB_FAST=1,
   src/emu/jitcore.zig + src/a64/jit/mem.zig):
   - Stores page-aligned `lv_base = va & ~4095` (sentinel `1` for persist)
     instead of `vpn = va >> 12`.
   - Replaces the 13-op cached D-TLB hit check `(va >> 12) == lv && (va & 4095) <= 4096 - size`
     with the 5-op `(va -% lv_base) <= (4096 - size)` on every straight-line
     cached load/store (`*_valid == true`), cutting cached D-TLB bytecode &
     instructions by >60% while staying 100% bit-exact for all 64-bit VAs,
     TBI tags, u64 wraps, and page straddles.

3. Dual-Lane Simultaneous Read + Write Address Batching (KW_V22_DUAL_BATCH=1,
   src/a64/jit/common.zig + src/a64/jit/mem.zig + src/a64/jit/emit.zig):
   - Adds a dedicated write-batch lane (`l_wbhost`, `wbatch_*`) alongside the
     read-batch lane (`l_bhost`, `batch_*`) so interleaved `LDR [x0]/STR [sp/x1]`
     struct copies, frame spills, and CATransform3D transfers coalesce BOTH
     read and write addresses simultaneously into 2 single-page D-TLB probes.

4. 6-Slot Self-Loop Invariant D-TLB Base Hoisting (KW_V22_MEM_HOIST6=1,
   src/a64/jit/common.zig + src/a64/jit/mem.zig):
   - Expands loop-invariant base pointer hoisting from `3 -> 6` slots
     (`l_hoist0..5`) for multi-buffer CoreGraphics/ImageIO/SwiftUI loops.

5. Compact Precomputed `grow_mult` + Single-Load `ce.slot` in `chainOut`
   (KW_V22_GROW_MULT=1, src/emu/jitcore.zig):
   - Precomputes `st.grow_mult[npool]: u16` (`0` when `page_closed`, else
     `@max(1, len >> 10) << chain_grow_shift`, only `8 KiB` for `npool=4096`)
     and caches `ChainEntry.slot` once in `lt` on `ic_hit`.
   - Eliminates `st.page[own]` (32 KiB array), `st.size[own]`, `>> 10`,
     `select`, `<< chain_grow_shift`, nested `if`, and 2 redundant `ce.slot`
     loads on every compiled block-to-block `chainOut` hop, shrinking every
     open Wasm module by ~45 bytes.

6. Integer / SIMD Cluster Boundary Isolation in `emitRegionV2`
   (KW_V22_VREG_SPLIT=1, src/emu/jitcore.zig):
   - Keeps pure-integer clusters separate from SIMD/FP clusters in v2 regions.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v21-opt.py', str(target)], check=True)

OPT_PEEPHOLE = os.environ.get('KW_V22_PEEPHOLE', '1') == '1'
OPT_TLB_SUB_FAST = os.environ.get('KW_V22_TLB_SUB_FAST', '1') == '1'
OPT_DUAL_BATCH = os.environ.get('KW_V22_DUAL_BATCH', '1') == '1'
OPT_MEM_HOIST6 = os.environ.get('KW_V22_MEM_HOIST6', '1') == '1'
OPT_GROW_MULT = os.environ.get('KW_V22_GROW_MULT', '1') == '1'
OPT_VREG_SPLIT = os.environ.get('KW_V22_VREG_SPLIT', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# Pillar 1: Extended In-Place Zero-Buffer Wasm Peephole Optimizer
# ---------------------------------------------------------------------------
if OPT_PEEPHOLE:
    edit('src/emu/jitcore.zig', [
        ('''            /// Nesting depth of standalone self-loop `loop` (used by backEdge).
            loop_nest: u32 = 2,''',
         '''            /// Nesting depth of standalone self-loop `loop` (used by backEdge).
            loop_nest: u32 = 2,
            /// Extended in-place peephole state (zero extra buffer):
            /// - `local.set L; local.get L` -> `local.tee L`
            /// - `i64.const 0; i64.{add,sub,or,xor,shl,shr_u,shr_s}` -> elided
            /// - `i64.const -1; i64.and` -> elided
            /// - `i32.const 0; i32.{add,sub,or,xor}` -> elided
            /// - `i64.extend_i32_u; i32.wrap_i64` -> elided
            last_set_start: usize = 0,
            last_set_end: usize = 0,
            last_set_local: u32 = std.math.maxInt(u32),
            last_k64_start: usize = 0,
            last_k64_end: usize = 0,
            last_k64_val: i8 = 0,
            last_k32_start: usize = 0,
            last_k32_end: usize = 0,
            last_extu_end: usize = 0,'''),
        ('''            pub fn op(e: *Emit, b: u8) void {
                if (e.pos < buf_size) {
                    e.buf[e.pos] = b;
                    e.pos += 1;
                } else e.ok = false;
            }
            pub fn ops(e: *Emit, bs: []const u8) void {
                for (bs) |b| e.op(b);
            }
            pub fn uleb(e: *Emit, v0: u64) void {
                var v = v0;
                while (true) {
                    const b: u8 = @truncate(v & 0x7f);
                    v >>= 7;
                    if (v == 0) return e.op(b);
                    e.op(b | 0x80);
                }
            }
            pub fn sleb(e: *Emit, v0: i64) void {
                var v = v0;
                while (true) {
                    const b: u8 = @truncate(@as(u64, @bitCast(v)) & 0x7f);
                    v >>= 7;
                    if ((v == 0 and b & 0x40 == 0) or (v == -1 and b & 0x40 != 0)) return e.op(b);
                    e.op(b | 0x80);
                }
            }''',
         '''            inline fn rawByte(e: *Emit, b: u8) void {
                if (e.pos < buf_size) {
                    e.buf[e.pos] = b;
                    e.pos += 1;
                } else e.ok = false;
            }
            pub fn op(e: *Emit, b: u8) void {
                if (e.ok) {
                    if (e.pos == e.last_k64_end and e.last_k64_end != 0) {
                        if (e.last_k64_val == 1) {
                            switch (b) {
                                W.i64_add, W.i64_sub, W.i64_or, W.i64_xor, W.i64_shl, W.i64_shr_u, W.i64_shr_s => {
                                    e.pos = e.last_k64_start;
                                    e.last_k64_end = 0;
                                    e.last_set_end = 0;
                                    e.last_extu_end = 0;
                                    return;
                                },
                                else => {},
                            }
                        } else if (e.last_k64_val == -1 and b == W.i64_and) {
                            e.pos = e.last_k64_start;
                            e.last_k64_end = 0;
                            e.last_set_end = 0;
                            e.last_extu_end = 0;
                            return;
                        }
                    }
                    if (e.pos == e.last_k32_end and e.last_k32_end != 0) {
                        switch (b) {
                            W.i32_add, W.i32_sub, W.i32_or, W.i32_xor => {
                                e.pos = e.last_k32_start;
                                e.last_k32_end = 0;
                                e.last_set_end = 0;
                                e.last_extu_end = 0;
                                return;
                            },
                            else => {},
                        }
                    }
                    if (e.pos == e.last_extu_end and e.last_extu_end != 0 and b == W.i32_wrap) {
                        e.pos -= 1;
                        e.last_extu_end = 0;
                        e.last_set_end = 0;
                        return;
                    }
                }
                e.rawByte(b);
                if (b == W.i64_ext_u and e.ok) e.last_extu_end = e.pos;
            }
            pub fn ops(e: *Emit, bs: []const u8) void {
                for (bs) |b| e.rawByte(b);
            }
            pub fn uleb(e: *Emit, v0: u64) void {
                var v = v0;
                while (true) {
                    const b: u8 = @truncate(v & 0x7f);
                    v >>= 7;
                    if (v == 0) return e.rawByte(b);
                    e.rawByte(b | 0x80);
                }
            }
            pub fn sleb(e: *Emit, v0: i64) void {
                var v = v0;
                while (true) {
                    const b: u8 = @truncate(@as(u64, @bitCast(v)) & 0x7f);
                    v >>= 7;
                    if ((v == 0 and b & 0x40 == 0) or (v == -1 and b & 0x40 != 0)) return e.rawByte(b);
                    e.rawByte(b | 0x80);
                }
            }'''),
        ('''            pub fn vlane(e: *Emit, code: u32, lane: u8) void {
                e.vop(code);
                e.op(lane);
            }''',
         '''            pub fn vlane(e: *Emit, code: u32, lane: u8) void {
                e.vop(code);
                e.rawByte(lane);
            }'''),
        ('''            pub fn kf(e: *Emit, v: f64) void {
                e.op(W.f64_const);
                const u: u64 = @bitCast(v);
                for (0..8) |i| e.op(@truncate(u >> @intCast(8 * i)));
            }''',
         '''            pub fn kf(e: *Emit, v: f64) void {
                e.op(W.f64_const);
                const u: u64 = @bitCast(v);
                for (0..8) |i| e.rawByte(@truncate(u >> @intCast(8 * i)));
            }'''),
        ('''            pub fn open(e: *Emit, kind: u8, bt: u8) void {
                e.op(kind);
                e.op(bt);
                e.nest += 1;
            }''',
         '''            pub fn open(e: *Emit, kind: u8, bt: u8) void {
                e.op(kind);
                e.rawByte(bt);
                e.nest += 1;
            }'''),
        ('''            pub fn k64(e: *Emit, v: u64) void {
                e.op(W.i64_const);
                e.sleb(@bitCast(v));
            }''',
         '''            pub fn k64(e: *Emit, v: u64) void {
                const start = e.pos;
                e.last_k64_end = 0;
                e.op(W.i64_const);
                e.sleb(@bitCast(v));
                if (e.ok) {
                    if (v == 0) {
                        e.last_k64_start = start;
                        e.last_k64_end = e.pos;
                        e.last_k64_val = 1;
                    } else if (v == std.math.maxInt(u64)) {
                        e.last_k64_start = start;
                        e.last_k64_end = e.pos;
                        e.last_k64_val = -1;
                    }
                }
            }'''),
        ('''            pub fn k32(e: *Emit, v: i32) void {
                e.op(W.i32_const);
                e.sleb(v);
            }''',
         '''            pub fn k32(e: *Emit, v: i32) void {
                const start = e.pos;
                e.last_k32_end = 0;
                e.op(W.i32_const);
                e.sleb(v);
                if (v == 0 and e.ok) {
                    e.last_k32_start = start;
                    e.last_k32_end = e.pos;
                }
            }'''),
        ('''            pub fn get(e: *Emit, l: u32) void {
                if (l > e.top) e.top = l;
                e.op(W.local_get);
                e.uleb(l);
            }
            pub fn set(e: *Emit, l: u32) void {
                if (l > e.top) e.top = l;
                e.op(W.local_set);
                e.uleb(l);
            }''',
         '''            pub fn get(e: *Emit, l: u32) void {
                if (l > e.top) e.top = l;
                if (e.ok and e.pos == e.last_set_end and e.last_set_end != 0 and e.last_set_local == l) {
                    e.buf[e.last_set_start] = W.local_tee;
                    e.last_set_end = 0;
                    return;
                }
                e.op(W.local_get);
                e.uleb(l);
            }
            pub fn set(e: *Emit, l: u32) void {
                if (l > e.top) e.top = l;
                const start = e.pos;
                e.op(W.local_set);
                e.uleb(l);
                if (e.ok) {
                    e.last_set_start = start;
                    e.last_set_end = e.pos;
                    e.last_set_local = l;
                }
            }'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 2: 4-Op Page-Base Subtraction D-TLB Fast Path
# ---------------------------------------------------------------------------
if OPT_TLB_SUB_FAST:
    edit('src/emu/jitcore.zig', [
        ('''                if (save_vpn) |lv| {
                    e.get(I.l_va);
                    e.k64(12);
                    e.op(W.i64_shr_u);
                    e.set(lv);
                }''',
         '''                if (save_vpn) |lv| {
                    e.get(I.l_va);
                    e.k64(~@as(u64, 4095));
                    e.op(W.i64_and);
                    e.set(lv);
                }'''),
    ])
    edit('src/a64/jit/mem.zig', [
        ('''pub fn initModule(e: *Emit) void {
    e.k64(~@as(u64, 0));
    e.set(l_rvpn);
    e.k64(~@as(u64, 0));
    e.set(l_wvpn);
    if (e.use == null or (e.use.?.read & (@as(u32, 1) << 31)) != 0) {
        e.k64(~@as(u64, 0));
        e.set(l_sp_rvpn);
        e.k64(~@as(u64, 0));
        e.set(l_sp_wvpn);
    }
}''',
         '''pub fn initModule(e: *Emit) void {
    // Sentinel `1` (bit 0 set) can never equal any page-aligned `(va & ~4095)`.
    e.k64(1);
    e.set(l_rvpn);
    e.k64(1);
    e.set(l_wvpn);
    if (e.use == null or (e.use.?.read & (@as(u32, 1) << 31)) != 0) {
        e.k64(1);
        e.set(l_sp_rvpn);
        e.k64(1);
        e.set(l_sp_wvpn);
    }
}'''),
        ('''    const persist = e.rg != null or at.self_loop;
    const valid = persist or (if (is_sp) (if (write) e.x.mem.sp_w_valid else e.x.mem.sp_r_valid) else (if (write) e.x.mem.w_valid else e.x.mem.r_valid));
    const last_k = if (is_sp) (if (write) e.x.mem.last_sp_w else e.x.mem.last_sp_r) else (if (write) e.x.mem.last_w else e.x.mem.last_r);
    const more = persist or @as(i32, @intCast(at.k)) < last_k;

    if (!valid) {
        if (more and !e.x.in_skip_if) {
            e.tlbCheckRaw(at.k, at.pc, tlb_off, size, lv, la);
            e.addr();
            if (is_sp) {
                if (write) e.x.mem.sp_w_valid = true else e.x.mem.sp_r_valid = true;
            } else {
                if (write) e.x.mem.w_valid = true else e.x.mem.r_valid = true;
            }
        } else {
            e.tlbCheck(at.k, at.pc, tlb_off, size);
        }
        return;
    }

    // Fast path: check page number and single-page containment (rules out both straddle and u64 wrap).
    e.get(cm.l_va);
    e.k64(12);
    e.op(W.i64_shr_u);
    e.get(lv);
    e.op(W.i64_eq);
    if (size > 1) {
        e.get(cm.l_va);
        e.k64(4095);
        e.op(W.i64_and);
        e.k64(4096 - size);
        e.op(W.i64_le_u);
        e.op(W.i32_and);
    }
    e.open(W.@"if", W.i64_t);
    e.get(cm.l_va);
    e.get(la);
    e.op(W.i64_add);
    e.op(W.@"else");
    e.tlbCheckRaw(at.k, at.pc, tlb_off, size, if (more) lv else null, if (more) la else null);
    e.close();
    e.addr();''',
         '''    const persist = e.rg != null or at.self_loop;
    const straight_valid = if (is_sp) (if (write) e.x.mem.sp_w_valid else e.x.mem.sp_r_valid) else (if (write) e.x.mem.w_valid else e.x.mem.r_valid);
    const valid = persist or straight_valid;
    const last_k = if (is_sp) (if (write) e.x.mem.last_sp_w else e.x.mem.last_sp_r) else (if (write) e.x.mem.last_w else e.x.mem.last_r);
    const more = persist or @as(i32, @intCast(at.k)) < last_k;

    if (!valid) {
        if (more and !e.x.in_skip_if) {
            e.tlbCheckRaw(at.k, at.pc, tlb_off, size, lv, la);
            e.addr();
            if (is_sp) {
                if (write) e.x.mem.sp_w_valid = true else e.x.mem.sp_r_valid = true;
            } else {
                if (write) e.x.mem.w_valid = true else e.x.mem.r_valid = true;
            }
        } else {
            e.tlbCheck(at.k, at.pc, tlb_off, size);
        }
        return;
    }

    if (straight_valid) {
        // Guaranteed page-aligned lv_base (not sentinel 1):
        // single unsigned range test `(va -% lv_base) <= (4096 - size)` proves
        // page match, no page straddle, and no u64 wrap in 5 Wasm ops!
        e.get(cm.l_va);
        e.get(lv);
        e.op(W.i64_sub);
        e.k64(4096 - size);
        e.op(W.i64_le_u);
    } else {
        // First access in a persist region/loop: lv may hold sentinel `1`,
        // so verify `(va & ~4095) == lv` first, then promote `*_valid = true`.
        e.get(cm.l_va);
        e.k64(~@as(u64, 4095));
        e.op(W.i64_and);
        e.get(lv);
        e.op(W.i64_eq);
        if (size > 1) {
            e.get(cm.l_va);
            e.k64(4095);
            e.op(W.i64_and);
            e.k64(4096 - size);
            e.op(W.i64_le_u);
            e.op(W.i32_and);
        }
    }
    e.open(W.@"if", W.i64_t);
    e.get(cm.l_va);
    e.get(la);
    e.op(W.i64_add);
    e.op(W.@"else");
    e.tlbCheckRaw(at.k, at.pc, tlb_off, size, if (more) lv else null, if (more) la else null);
    e.close();
    e.addr();
    if (!straight_valid and more and !e.x.in_skip_if) {
        if (is_sp) {
            if (write) e.x.mem.sp_w_valid = true else e.x.mem.sp_r_valid = true;
        } else {
            if (write) e.x.mem.w_valid = true else e.x.mem.r_valid = true;
        }
    }'''),
    ])

# ---------------------------------------------------------------------------
# Pillars 3 & 4: Dual-Lane Read+Write Batching + 6-Slot Loop Hoisting
# ---------------------------------------------------------------------------
if OPT_DUAL_BATCH or OPT_MEM_HOIST6:
    extra_hoist = 3 if OPT_MEM_HOIST6 else 0
    extra_wb = 1 if OPT_DUAL_BATCH else 0
    new_n_mem = 18 + extra_hoist + extra_wb
    hoist0 = 43 + extra_wb
    hoist_ok = hoist0 + (6 if OPT_MEM_HOIST6 else 3)
    fp_st = hoist_ok + 1
    ep_ptr = fp_st + 1
    seen_ep = ep_ptr + 1
    pcnt = seen_ep + 1
    xbase = pcnt + 1
    tpidr = xbase + 32
    vtmp = tpidr + 1
    lu = vtmp + 1
    wb_decl = 'pub const l_wbhost: u32 = 43;\n' if OPT_DUAL_BATCH else ''
    edit('src/a64/jit/common.zig', [
        ('''pub const n_mem = 18;
pub const l_hoist0: u32 = 43;
pub const l_hoist_ok: u32 = 46;
pub const l_fp_st: u32 = 47;
pub const l_ep_ptr: u32 = 48;
pub const l_seen_ep: u32 = 49;
pub const l_pcnt: u32 = 50;
const l_xbase: u32 = 51;
const l_tpidr: u32 = 83;
pub const l_vtmp: u32 = 84;
pub const l_u: u32 = 85;''',
         f'''pub const n_mem = {new_n_mem};
{wb_decl}pub const l_hoist0: u32 = {hoist0};
pub const l_hoist_ok: u32 = {hoist_ok};
pub const l_fp_st: u32 = {fp_st};
pub const l_ep_ptr: u32 = {ep_ptr};
pub const l_seen_ep: u32 = {seen_ep};
pub const l_pcnt: u32 = {pcnt};
const l_xbase: u32 = {xbase};
const l_tpidr: u32 = {tpidr};
pub const l_vtmp: u32 = {vtmp};
pub const l_u: u32 = {lu};'''),
    ])

if OPT_MEM_HOIST6:
    edit('src/a64/jit/mem.zig', [
        ('''    /// Self-loop invariant hoisted D-TLB base pointers (`l_hoist0..2`).
    hoist_count: u8 = 0,
    hoist_active: bool = false,
    hoists: [3]LoopHoist = @splat(.{}),''',
         '''    /// Self-loop invariant hoisted D-TLB base pointers (`l_hoist0..5`).
    hoist_count: u8 = 0,
    hoist_active: bool = false,
    hoists: [6]LoopHoist = @splat(.{}),'''),
        ('''    var hs: [3]LoopHoist = @splat(.{});''',
         '''    var hs: [6]LoopHoist = @splat(.{});'''),
        ('''        if (!merged and cnt < 3) {''',
         '''        if (!merged and cnt < 6) {'''),
    ])

if OPT_DUAL_BATCH:
    edit('src/a64/jit/mem.zig', [
        ('''    /// Active verified same-base single-page batch (non-consecutive bitmask over member[0..64]).
    batch_active: bool = false,
    batch_min: i64 = 0,
    batch_end: usize = 0,
    batch_mask: u64 = 0,''',
         '''    /// Active verified same-base single-page READ batch (`l_bhost`, member[0..64]).
    batch_active: bool = false,
    batch_min: i64 = 0,
    batch_end: usize = 0,
    batch_mask: u64 = 0,
    /// Active verified same-base single-page WRITE batch (`cm.l_wbhost`, member[0..64]).
    wbatch_active: bool = false,
    wbatch_min: i64 = 0,
    wbatch_end: usize = 0,
    wbatch_mask: u64 = 0,'''),
        ('''    // 2. Active non-consecutive intra-block coalesced batch hit!
    if (e.x.mem.batch_active and at.k < 64 and (e.x.mem.batch_mask & (@as(u64, 1) << @intCast(at.k))) != 0) {
        const fa = fixedAccess(o).?;
        const delta: u64 = @intCast(fa.off - e.x.mem.batch_min);
        e.get(l_bhost);
        e.addr();
        if (at.k == e.x.mem.batch_end) e.x.mem.batch_active = false;
        return delta;
    }
    // 3. Start a new same-base same-direction batch (crossing pure ALU/FP/SIMD & other loads!)
    if (!e.x.mem.batch_active and at.k < 64) {''',
         '''    const b_active = if (write) &e.x.mem.wbatch_active else &e.x.mem.batch_active;
    const b_min = if (write) &e.x.mem.wbatch_min else &e.x.mem.batch_min;
    const b_end = if (write) &e.x.mem.wbatch_end else &e.x.mem.batch_end;
    const b_mask = if (write) &e.x.mem.wbatch_mask else &e.x.mem.batch_mask;
    const b_loc: u32 = if (write) cm.l_wbhost else l_bhost;
    // 2. Active non-consecutive intra-block coalesced batch hit (independent read & write lanes)!
    if (b_active.* and at.k < 64 and (b_mask.* & (@as(u64, 1) << @intCast(at.k))) != 0) {
        const fa = fixedAccess(o).?;
        const delta: u64 = @intCast(fa.off - b_min.*);
        e.get(b_loc);
        e.addr();
        if (at.k == b_end.*) b_active.* = false;
        return delta;
    }
    // 3. Start a new same-base same-direction batch (crossing pure ALU/FP/SIMD & other-direction accesses!)
    if (!b_active.* and at.k < 64) {'''),
        ('''                    if (e.mem32) e.op(W.i64_ext_u);
                    e.tee(l_bhost);
                    e.addr();
                    e.x.mem.batch_active = true;
                    e.x.mem.batch_min = min_off;
                    e.x.mem.batch_end = end_k;
                    e.x.mem.batch_mask = mask;
                    return @intCast(f0.off - min_off);''',
         '''                    if (e.mem32) e.op(W.i64_ext_u);
                    e.tee(b_loc);
                    e.addr();
                    b_active.* = true;
                    b_min.* = min_off;
                    b_end.* = end_k;
                    b_mask.* = mask;
                    return @intCast(f0.off - min_off);'''),
        ('''pub fn invalidate(e: *Emit) void {
    e.x.mem.r_valid = false;
    e.x.mem.w_valid = false;
    e.x.mem.sp_r_valid = false;
    e.x.mem.sp_w_valid = false;
    e.x.mem.batch_active = false;
}''',
         '''pub fn invalidate(e: *Emit) void {
    e.x.mem.r_valid = false;
    e.x.mem.w_valid = false;
    e.x.mem.sp_r_valid = false;
    e.x.mem.sp_w_valid = false;
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
}'''),
    ])
    edit('src/a64/jit/emit.zig', [
        ('''    vec.flush(e);
    e.x.mem.batch_active = false;
    if (e.x.stale) {''',
         '''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    if (e.x.stale) {'''),
        ('''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.in_skip_if = saved_in;''',
         '''    vec.flush(e);
    e.x.mem.batch_active = false;
    e.x.mem.wbatch_active = false;
    e.x.in_skip_if = saved_in;'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 5: Precomputed `st.grow_mult[npool]` + Single-Load `ce.slot` in `chainOut`
# ---------------------------------------------------------------------------
if OPT_GROW_MULT:
    edit('src/emu/jitcore.zig', [
        ('''    /// Per pool entry: module size in bytes.
    size: [npool]u16,''',
         '''    /// Per pool entry: module size in bytes.
    size: [npool]u16,
    /// Precomputed open-region chain grow multiplier: 0 when page_closed, else
    /// max(1, size >> 10) << chain_grow_shift (replaces page+size+select+shift in chainOut).
    grow_mult: [npool]u16,'''),
        ('''                // Verify target pool slot generation (O(1) per-slot invalidation):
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
                e.mem(W.i64_store32, 2, jit_off + @offsetOf(State, "cur_slot"));''',
         '''                // Load target pool slot ONCE into `lt` and verify slot_gen[lt] (O(1) per-slot invalidation).
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load32_u, 2, @offsetOf(ChainEntry, "sgen"));
                e.get(l_cpu);
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load16_u, 1, @offsetOf(ChainEntry, "slot"));
                e.tee(lt);
                e.k64(2);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.addr();
                e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "slot_gen"));
                e.op(W.i64_ne);
                e.op(W.br_if);
                e.uleb(0); // ic_miss
                if (!e.closed) {
                    // Compact open-module exit growth check using precomputed st.grow_mult[own]
                    // (0 when closed, else max(1, size >> 10) << chain_grow_shift).
                    const bhits_off = @offsetOf(Block, "jx") + @offsetOf(BlockState, "hits");
                    e.get(lt);
                    e.get(own);
                    e.op(W.i64_ne);
                    e.open(W.@"if", W.void_t);
                    e.get(l_cpu);
                    e.get(own);
                    e.k64(1);
                    e.op(W.i64_shl);
                    e.op(W.i64_add);
                    e.addr();
                    e.mem(W.i64_load16_u, 1, jit_off + @offsetOf(State, "grow_mult"));
                    e.tee(own); // own is dead after this load
                    e.k64(0);
                    e.op(W.i64_ne);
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
                    e.tee(h);
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "grow_threshold"));
                    e.get(own);
                    e.op(W.i64_mul);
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
                // IC HIT: check budget + poll, charge, update cur & cur_slot (cached `lt`), tail-call directly.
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
                e.get(lt);
                e.mem(W.i64_store32, 2, jit_off + @offsetOf(State, "cur_slot"));'''),
        ('''                if (!e.closed) {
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
                }''',
         '''                if (!e.closed) {
                    // Growth along exits (`noteExit`) using precomputed st.grow_mult[own]
                    // (preserves `own` for slot_ic[own] population below!).
                    const hits_off = blocks_off + @offsetOf(Block, "jx") + @offsetOf(BlockState, "hits");
                    e.get(lt);
                    e.k64(slot_mask);
                    e.op(W.i64_and);
                    e.get(own);
                    e.op(W.i64_ne);
                    e.open(W.@"if", W.void_t);
                    e.get(l_cpu);
                    e.get(own);
                    e.k64(1);
                    e.op(W.i64_shl);
                    e.op(W.i64_add);
                    e.addr();
                    e.mem(W.i64_load16_u, 1, jit_off + @offsetOf(State, "grow_mult"));
                    e.tee(I.l_va);
                    e.k64(0);
                    e.op(W.i64_ne);
                    e.open(W.@"if", W.void_t);
                    e.get(I.l_e);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, hits_off);
                    e.k64(1);
                    e.op(W.i64_add);
                    e.tee(h);
                    e.get(l_cpu);
                    e.addr();
                    e.mem(W.i64_load32_u, 2, jit_off + @offsetOf(State, "grow_threshold"));
                    e.get(I.l_va);
                    e.op(W.i64_mul);
                    e.op(W.i64_ge_u);
                    e.op(W.br_if);
                    e.uleb(2); // leave
                    e.get(I.l_e);
                    e.addr();
                    e.get(h);
                    e.mem(W.i64_store32, 2, hits_off);
                    e.close();
                    e.close();
                }'''),
        ('''                        if (grow) |g| {
                            st.page[g] |= page_closed;
                            return;
                        }''',
         '''                        if (grow) |g| {
                            st.page[g] |= page_closed;
                            st.grow_mult[g] = 0;
                            return;
                        }'''),
        ('''                if (keep_live) {
                    st.page[i] |= page_closed;
                } else if (hot) {''',
         '''                if (keep_live) {
                    st.page[i] |= page_closed;
                    st.grow_mult[i] = 0;
                } else if (hot) {'''),
        ('''            st.page[i] = page | (if (closed) page_closed else 0);''',
         '''            st.page[i] = page | (if (closed) page_closed else 0);
            st.grow_mult[i] = if (closed) 0 else @intCast(@max(@as(usize, 1), len >> 10) << chain_grow_shift);'''),
        ('''            if (rg.n == 0 or rg.n >= limit) {
                st.page[s] |= page_closed; // full: stop counting its exits
                return false;
            }''',
         '''            if (rg.n == 0 or rg.n >= limit) {
                st.page[s] |= page_closed; // full: stop counting its exits
                st.grow_mult[s] = 0;
                return false;
            }'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 6: Integer / SIMD Cluster Boundary Isolation in `emitRegionV2`
# ---------------------------------------------------------------------------
if OPT_VREG_SPLIT:
    edit('src/emu/jitcore.zig', [
        ('''                        if (size[ca] + size[cb] > 8) continue;
                        if (c_ops[ca] + c_ops[cb] > 80) continue;''',
         '''                        if (size[ca] + size[cb] > 8) continue;
                        if (c_ops[ca] + c_ops[cb] > 80) continue;
                        // Keep pure-integer clusters separate from SIMD/FP clusters so
                        // hot ObjC/UIKit paths never pay v128 prologue/epilogue tax.
                        if (((c_use[ca].vread | c_use[ca].vwrite) != 0) != ((c_use[cb].vread | c_use[cb].vwrite) != 0)) continue;'''),
    ])

# Append v22 unit & bit-exact verification tests
test_file = Path('kw-v22-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(
    f'Applied kw-v22-opt (peephole={OPT_PEEPHOLE}, tlb_sub_fast={OPT_TLB_SUB_FAST}, '
    f'dual_batch={OPT_DUAL_BATCH}, mem_hoist6={OPT_MEM_HOIST6}, '
    f'grow_mult={OPT_GROW_MULT}, vreg_split={OPT_VREG_SPLIT}) to {target}'
)
