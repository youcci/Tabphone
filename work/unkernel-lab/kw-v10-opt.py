# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v10 ARM64 JIT optimizations layered cleanly on top of kw-v9-opt:
1. Complete AdvSIMD single-structure & replicate loads/stores (vec.zig):
   - Lowers LD2R, LD3R, LD4R (all element sizes B/H/S/D, Q=0/1, imm/reg post-index,
     V31->V0 wrap) and LD2..LD4 / ST2..ST4 single-lane directly to one single-page
     D-TLB check (mem.tlbFast) + Wasm SIMD128 load_splat / load_lane / store_lane.
   - Brings simd_ldst.zig JIT coverage to 100% (zero interpreter spills for any
     AdvSIMD structure load/store).
2. Pure Vector FP16 FABS / FNEG (.4H / .8H, FEAT_ASIMDHP) (vec.zig + alu.zig + emit.zig):
   - Lowers FABS Vd.{4H,8H}, Vn.{4H,8H} and FNEG Vd.{4H,8H}, Vn.{4H,8H} directly to
     one v128.and(0x7fff...) / v128.xor(0x8000...) instruction (exact for all u16
     bit patterns including NaN/-0.0/subnormal/Inf, independent of FPCR.FZ16, zero
     slow path), integrated with dead-flag and entry dead-load elimination.
3. Post-generic() Live Read-Only Reload Pruning (emit.zig):
   - In non-loop single-block modules, when a generic() interpreter call sets
     e.x.stale = true and a subsequent op triggers reload at index k, scan
     e.x.member[k..] and skip reloading read-only X/V/TPIDR/NZCV slots
     ((read & ~write) & ~rem_read) that are never read again in the block.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v9-opt.py', str(target)], check=True)

OPT_LDNR = os.environ.get('KW_V10_LDNR', '1') == '1'
OPT_VEC_FP16_UN = os.environ.get('KW_V10_VEC_FP16_UNARY', '1') == '1'
OPT_RELOAD_PRUNE = os.environ.get('KW_V10_RELOAD_PRUNE', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. Complete LD2R/LD3R/LD4R and LD2-4/ST2-4 single-lane in vec.zig
# ---------------------------------------------------------------------------
if OPT_LDNR:
    edit('src/a64/jit/vec.zig', [
        ('''/// simd_ldst.single with one structure element: LD1/ST1 (one lane), LD1R.
fn single(raw: u32) ?V {
    const post = bit(raw, 23);
    if (!post and bits(raw, 20, 16) != 0) return null;
    const opcode = bits(raw, 15, 13);
    if (opcode & 1 != 0 or bit(raw, 21)) return null; // LD2-LD4, ST2-ST4: calls
    const load = bit(raw, 22);
    var v = regs3(raw, if (load) .ld1s else .st1s);
    const qb: u8 = @intFromBool(v.q);
    const sbit: u8 = @intFromBool(bit(raw, 12));
    const size: u8 = @intCast(bits(raw, 11, 10));
    var index: u8 = 0;
    switch (opcode >> 1) {
        0 => {
            v.size = 0;
            index = (qb << 3) | (sbit << 2) | size;
        },
        1 => {
            if (size & 1 != 0) return null;
            v.size = 1;
            index = (qb << 2) | (sbit << 1) | (size >> 1);
        },
        2 => if (size == 0) {
            v.size = 2;
            index = (qb << 1) | sbit;
        } else {
            if (size != 1 or sbit != 0) return null;
            v.size = 3;
            index = qb;
        },
        else => {
            if (!load or sbit != 0) return null;
            v.k = .ld1r;
            v.size = @intCast(size);
        },
    }
    v.idx[0] = index;
    v.sh = 1;
    if (post) {
        if (v.m == 31) {
            v.x = 1;
            v.imm = @as(u64, 1) << v.size;
        } else v.x = 2;
    }
    return v;
}''',
         '''/// simd_ldst.single: LD1-LD4 / ST1-ST4 (one lane), LD1R-LD4R (replicate).
fn single(raw: u32) ?V {
    const post = bit(raw, 23);
    if (!post and bits(raw, 20, 16) != 0) return null;
    const opcode = bits(raw, 15, 13);
    const selem: u8 = @intCast((((opcode & 1) << 1) | @intFromBool(bit(raw, 21))) + 1);
    const load = bit(raw, 22);
    var v = regs3(raw, if (load) .ld1s else .st1s);
    const qb: u8 = @intFromBool(v.q);
    const sbit: u8 = @intFromBool(bit(raw, 12));
    const size: u8 = @intCast(bits(raw, 11, 10));
    var index: u8 = 0;
    switch (opcode >> 1) {
        0 => {
            v.size = 0;
            index = (qb << 3) | (sbit << 2) | size;
        },
        1 => {
            if (size & 1 != 0) return null;
            v.size = 1;
            index = (qb << 2) | (sbit << 1) | (size >> 1);
        },
        2 => if (size == 0) {
            v.size = 2;
            index = (qb << 1) | sbit;
        } else {
            if (size != 1 or sbit != 0) return null;
            v.size = 3;
            index = qb;
        },
        else => {
            if (!load or sbit != 0) return null;
            v.k = .ld1r;
            v.size = @intCast(size);
        },
    }
    v.idx[0] = index;
    v.sh = selem;
    if (post) {
        if (v.m == 31) {
            v.x = 1;
            v.imm = (@as(u64, 1) << v.size) * selem;
        } else v.x = 2;
    }
    return v;
}'''),
        ('''            for (0..v.sh) |j| u = u.with(if (v.k == .ld1 or v.k == .ldn or v.k == .ld1r) vw(v.d + @as(u8, @intCast(j))) else vr(v.d + @as(u8, @intCast(j))));
            if (v.k == .ld1s) u = u.with(vr(v.d)).with(vw(v.d));''',
         '''            for (0..v.sh) |j| {
                const r = v.d + @as(u8, @intCast(j));
                u = u.with(if (v.k == .ld1 or v.k == .ldn or v.k == .ld1r) vw(r) else if (v.k == .ld1s) vr(r).with(vw(r)) else vr(r));
            }'''),
        ('''/// LD1/ST1 of one lane, LD1R: one access of 1 << size bytes.
fn ldstSingle(e: *Emit, v: V, at: At) void {
    const n: u64 = @as(u64, 1) << v.size;
    cm.get(e, v.n);
    e.set(cm.l_va);
    mem.tlbFast(e, at, v.k == .st1s, n);
    switch (v.k) {
        .ld1s => {
            get(e, v.d);
            e.vop(@as(u32, 0x54) + v.size); // v128.load{8,16,32,64}_lane
            e.uleb(0);
            e.uleb(0);
            e.op(v.idx[0]);
            cm.setV(e, v.d);
        },
        .st1s => {
            get(e, v.d);
            e.vop(@as(u32, 0x58) + v.size); // v128.store{8,16,32,64}_lane
            e.uleb(0);
            e.uleb(0);
            e.op(v.idx[0]);
        },
        else => {
            e.vop(@as(u32, 0x07) + v.size); // v128.load{8,16,32,64}_splat
            e.uleb(0);
            e.uleb(0);
            cm.setVq(e, v.d, v.q);
        },
    }
    if (v.x != 0) {
        cm.get(e, v.n);
        if (v.x == 1) e.k64(v.imm) else cm.get(e, v.m);
        e.op(W.i64_add);
        cm.set(e, v.n);
    }
}''',
         '''/// LD1-4 / ST1-4 of one lane, LD1R-LD4R: single-page access of v.sh << size bytes.
fn ldstSingle(e: *Emit, v: V, at: At) void {
    const n: u64 = @as(u64, 1) << v.size;
    const total: u64 = n * v.sh;
    cm.get(e, v.n);
    e.set(cm.l_va);
    mem.tlbFast(e, at, v.k == .st1s, total);
    if (v.sh == 1) {
        switch (v.k) {
            .ld1s => {
                get(e, v.d);
                e.vop(@as(u32, 0x54) + v.size); // v128.load{8,16,32,64}_lane
                e.uleb(0);
                e.uleb(0);
                e.op(v.idx[0]);
                cm.setV(e, v.d);
            },
            .st1s => {
                get(e, v.d);
                e.vop(@as(u32, 0x58) + v.size); // v128.store{8,16,32,64}_lane
                e.uleb(0);
                e.uleb(0);
                e.op(v.idx[0]);
            },
            else => {
                e.vop(@as(u32, 0x07) + v.size); // v128.load{8,16,32,64}_splat
                e.uleb(0);
                e.uleb(0);
                cm.setVq(e, v.d, v.q);
            },
        }
    } else {
        // Keep base host address in cm.l_mem so each structure element loads/stores at k * n.
        if (e.mem32) e.op(W.i64_ext_u);
        e.set(cm.l_mem);
        for (0..v.sh) |k| {
            const r: u8 = (v.d + @as(u8, @intCast(k))) & 31;
            const off: u64 = n * k;
            e.get(cm.l_mem);
            e.addr();
            switch (v.k) {
                .ld1s => {
                    get(e, r);
                    e.vop(@as(u32, 0x54) + v.size); // v128.load{8,16,32,64}_lane
                    e.uleb(0);
                    e.uleb(off);
                    e.op(v.idx[0]);
                    cm.setV(e, r);
                },
                .st1s => {
                    get(e, r);
                    e.vop(@as(u32, 0x58) + v.size); // v128.store{8,16,32,64}_lane
                    e.uleb(0);
                    e.uleb(off);
                    e.op(v.idx[0]);
                },
                else => {
                    e.vop(@as(u32, 0x07) + v.size); // v128.load{8,16,32,64}_splat
                    e.uleb(0);
                    e.uleb(off);
                    cm.setVq(e, r, v.q);
                },
            }
        }
    }
    if (v.x != 0) {
        cm.get(e, v.n);
        if (v.x == 1) e.k64(v.imm) else cm.get(e, v.m);
        e.op(W.i64_add);
        cm.set(e, v.n);
    }
}'''),
    ])


# ---------------------------------------------------------------------------
# 2. Pure Vector FP16 FABS / FNEG (.4H / .8H, FEAT_ASIMDHP)
# ---------------------------------------------------------------------------
if OPT_VEC_FP16_UN:
    edit('src/a64/jit/vec.zig', [
        ('''    /// Vector FP16 arithmetic (FEAT_ASIMDHP: FADD/FSUB/FMUL/FDIV .4H/.8H) via f32x4 SIMD.
    fp_bin16,''',
         '''    /// Vector FP16 arithmetic (FEAT_ASIMDHP: FADD/FSUB/FMUL/FDIV .4H/.8H) via f32x4 SIMD.
    fp_bin16,
    /// Pure Vector FP16 sign bit-ops (FEAT_ASIMDHP): FABS (x=0) / FNEG (x=1) (.4H, .8H).
    fp16_un,'''),
        ('''    if (raw & 0x9f60_c400 == 0x0e40_0400) return threeSameFp16(raw);
    if (raw & 0x9f3e_0c00 == 0x0e30_0800) return across(raw);''',
         '''    if (raw & 0x9f60_c400 == 0x0e40_0400) return threeSameFp16(raw);
    if (raw & 0x9f7e_0c00 == 0x0e78_0800) return miscFp16Pure(raw);
    if (raw & 0x9f3e_0c00 == 0x0e30_0800) return across(raw);'''),
        ('''/// Vector FP16 three-same (FEAT_ASIMDHP): FADD, FSUB, FMUL, FDIV (.4H, .8H).
fn threeSameFp16(raw: u32) ?V {''',
         '''/// Vector FP16 two-reg misc pure sign ops (FEAT_ASIMDHP): FABS / FNEG (.4H, .8H).
/// Clearing or flipping bit 15 of each u16 lane is exact for all values (incl. NaN/Inf/-0).
fn miscFp16Pure(raw: u32) ?V {
    if (!bit(raw, 23) or bits(raw, 16, 12) != 0b01111) return null;
    var v = regs3(raw, .fp16_un);
    v.size = 1;
    v.x = @intFromBool(bit(raw, 29)); // 0 = FABS, 1 = FNEG
    v.feat = .asimdhp;
    return v;
}

/// Vector FP16 three-same (FEAT_ASIMDHP): FADD, FSUB, FMUL, FDIV (.4H, .8H).
fn threeSameFp16(raw: u32) ?V {'''),
        ('''        .un, .cmz, .shift, .shll, .across, .paird, .aesmc, .aesimc, .sha1h, .fp_sqrt, .fp_cmp0, .fp_cvtf, .fp_cvtz => vr(v.n).with(vw(v.d)),''',
         '''        .un, .fp16_un, .cmz, .shift, .shll, .across, .paird, .aesmc, .aesimc, .sha1h, .fp_sqrt, .fp_cmp0, .fp_cvtf, .fp_cvtz => vr(v.n).with(vw(v.d)),'''),
        ('''        .fp_bin16 => emitFpBin16(e, v, at),''',
         '''        .fp_bin16 => emitFpBin16(e, v, at),
        .fp16_un => {
            get(e, v.n);
            if (v.x == 0) {
                k128(e, 0x7fff_7fff_7fff_7fff, 0x7fff_7fff_7fff_7fff);
                vop(e, v128_and);
            } else {
                k128(e, 0x8000_8000_8000_8000, 0x8000_8000_8000_8000);
                vop(e, v128_xor);
            }
            cm.setVq(e, v.d, v.q);
        },'''),
    ])

    edit('src/a64/jit/emit.zig', [
        ('''                    .bin, .mla, .shlreg, .cmtst, .cmhu64, .bsl, .un, .cmz, .shift, .sra, .shll, .narrow, .shuf, .tbl, .across, .pair, .paird, .long, .immlog, .smov, .addlv, .addlp, .abd, .abdl, .halve, .clz, .rbit, .pmul, .rshr, .rsra, .rshrn, .hnarrow, .mul8, .urhadd32, .shlreg_bh, .rshlreg => v.feat == null,''',
         '''                    .bin, .mla, .shlreg, .cmtst, .cmhu64, .bsl, .un, .fp16_un, .cmz, .shift, .sra, .shll, .narrow, .shuf, .tbl, .across, .pair, .paird, .long, .immlog, .smov, .addlv, .addlp, .abd, .abdl, .halve, .clz, .rbit, .pmul, .rshr, .rsra, .rshrn, .hnarrow, .mul8, .urhadd32, .shlreg_bh, .rshlreg => v.feat == null or v.k == .fp16_un,'''),
    ])


# ---------------------------------------------------------------------------
# 3. Post-generic() Live Read-Only Reload Pruning in emit.zig
# ---------------------------------------------------------------------------
if OPT_RELOAD_PRUNE:
    edit('src/a64/jit/emit.zig', [
        ('''    if (e.x.stale and (family(o.h) != .none or fast != null or aok or zl != null or vok or cok)) {
        reload(e);
        e.x.stale = false;
    }''',
         '''    if (e.x.stale and (family(o.h) != .none or fast != null or aok or zl != null or vok or cok)) {
        reloadAt(e, k, self_loop);
        e.x.stale = false;
    }'''),
        ('''/// Load every register local of the module again (after `generic`).
fn reload(e: *Emit) void {
    const u = e.use.?.*;
    prologue(e, u);
}''',
         '''/// Load every register local of the module again (after `generic`).
fn reload(e: *Emit) void {
    const u = e.use.?.*;
    prologue(e, u);
}

/// Reload after `generic` at op index `k`. In non-loop single-block modules,
/// read-only slots (read & ~write) that are never read in member[k..] are dead
/// on every path out (epilogue only stores `write` slots) and need not be loaded.
fn reloadAt(e: *Emit, k: usize, self_loop: bool) void {
    const u = e.use.?.*;
    if (e.rg != null or self_loop or k >= e.x.member.len) {
        prologue(e, u);
        return;
    }
    var rem: Use = .{};
    for (e.x.member[k..]) |mo| rem.add(usage(mo));
    // Must keep every `write` slot (epilogue writes them back) plus any remaining read.
    const live_x = u.write | (u.read & rem.read);
    const live_v = u.vwrite | (u.vread & rem.vread);
    const live_t = u.tpidr_write or (u.tpidr_read and rem.tpidr_read);
    const live_f = u.flags_write or (u.flags_read and rem.flags_read);
    for (0..32) |s| {
        if (live_x & (@as(u32, 1) << @intCast(s)) != 0) load(e, W.i64_load, 3, @intCast(s), cm.local(@intCast(s)));
    }
    for (0..32) |n| {
        if (live_v & (@as(u32, 1) << @intCast(n)) != 0) cm.loadV(e, @intCast(n));
    }
    if (live_t) load(e, W.i64_load, 3, O.tpidr_slot, cm.local(O.tpidr_slot));
    if (live_f) load(e, W.i64_load32_u, 2, O.nzcv_slot, cm.l_nzcv);
    mem.initModule(e);
}'''),
    ])


# 4. Append v10 JIT unit + lockstep tests
test_file = Path('kw-v10-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v10-opt (ldnr={OPT_LDNR}, vec_fp16_un={OPT_VEC_FP16_UN}, reload_prune={OPT_RELOAD_PRUNE}) to {target}')
