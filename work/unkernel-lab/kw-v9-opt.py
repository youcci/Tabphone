# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v9 ARM64 JIT optimizations layered cleanly on top of kw-v8-opt:
1. Unlock unreachable scalarMiscFp in vec.zig (upstream dead-code bug fix):
   - Line 377 and line 379 shared the exact same mask (0xdf3e_0c00 == 0x5e20_0800),
     making scalarMiscFp (scalar AdvSIMD FCMGT/FCMEQ/FCMLT/FCMGE/FCMLE #0, S/D)
     100% dead code and forcing full register spill + jitFp interpreter calls.
   - Chaining `scalarMisc(raw) orelse scalarMiscFp(raw)` lowers all 10 scalar
     AdvSIMD FP zero-compares inline to Wasm SIMD128.
2. Entry Prologue Dead-Load Elimination (emit.zig + jitcore.zig):
   - Standard single-block and region modules always enter at member 0 op 0.
   - Any X/V register or NZCV flag unconditionally written by straight-line
     non-faulting ALU/bits/pure-gen/pure-int-vec ops at the start of member 0
     before any read, fault, branch, or generic call does not need to be loaded
     from guest register memory in prologueEntry().
   - Shrinks Wasm module code size (faster WebAssembly.Module compilation +
     smaller OPFS JIT cache) and removes redundant entry L1 loads on every
     chained tail-call. reload() and multi-entry emitCluster() remain unchanged.
3. Compact Stage 2 -> Stage 1 slot_ic[own] Promotion (jitcore.zig):
   - When chainOut misses L1 monomorphic slot_ic[own] but hits L2 polymorphic
     chain_cache[hash(l_npc)], copy the 32-byte ChainEntry into slot_ic[own]
     (two v128 load/stores when SIMD is enabled) so subsequent exits from the
     caller hit zero-hash L1 slot_ic[own] directly without probing chain_cache.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v8-opt.py', str(target)], check=True)

OPT_SCALAR_FP = os.environ.get('KW_V9_SCALAR_FP', '1') == '1'
OPT_DEAD_PROLOGUE = os.environ.get('KW_V9_DEAD_PROLOGUE', '1') == '1'
# Measured ablation on iOS 24B156: inline Stage 2 -> Stage 1 v128 copy in chainOut
# inflated emitted Wasm jitBytes by +4.3% (+12 MB) and added dirty cache-line writes on
# polymorphic callees, regressing unlock and drag jitter. Keep opt-in via KW_V9_SIC_PROMOTE=1.
OPT_SIC_PROMOTE = os.environ.get('KW_V9_SIC_PROMOTE', '0') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. Unlock dead-code scalarMiscFp in vec.zig (FCM* #0, S/D -> Wasm SIMD128)
# ---------------------------------------------------------------------------
if OPT_SCALAR_FP:
    edit('src/a64/jit/vec.zig', [
        ('''        if (raw & 0xdf3e_0c00 == 0x5e20_0800) return scalarMisc(raw);
        if (raw & 0xdf80_0400 == 0x5f00_0400) return shiftImm(raw, true);
        if (raw & 0xdf3e_0c00 == 0x5e20_0800) return scalarMiscFp(raw);''',
         '''        if (raw & 0xdf3e_0c00 == 0x5e20_0800) return scalarMisc(raw) orelse scalarMiscFp(raw);
        if (raw & 0xdf80_0400 == 0x5f00_0400) return shiftImm(raw, true);'''),
    ])


# ---------------------------------------------------------------------------
# 2. Entry Prologue Dead-Load Elimination (emit.zig + jitcore.zig)
# ---------------------------------------------------------------------------
if OPT_DEAD_PROLOGUE:
    edit('src/a64/jit/emit.zig', [
        ('''pub fn prologue(e: *Emit, use: Use) void {
    const live = use.read | use.write;
    for (0..32) |s| {
        if (live & (@as(u32, 1) << @intCast(s)) != 0) load(e, W.i64_load, 3, @intCast(s), cm.local(@intCast(s)));
    }
    const vlive = use.vread | use.vwrite;
    for (0..32) |n| {
        if (vlive & (@as(u32, 1) << @intCast(n)) != 0) cm.loadV(e, @intCast(n));
    }
    if (use.tpidr_read or use.tpidr_write) load(e, W.i64_load, 3, O.tpidr_slot, cm.local(O.tpidr_slot));
    // regs.nzcv is the low half of its slot (fpcr the high half).
    if (use.flags_read or use.flags_write) load(e, W.i64_load32_u, 2, O.nzcv_slot, cm.l_nzcv);
    mem.initModule(e);
}''',
         '''fn isPureEntryOp(e: *Emit, o: Op) bool {
    return switch (family(o.h)) {
        .alu, .bits => true,
        .mem, .branch => false,
        .none => blk: {
            const raw = o.aux();
            if (gen.decode(raw)) |f| {
                if (!gen.enabled(e, f)) break :blk false;
                break :blk switch (f.kind) {
                    .to_x, .from_x, .movi, .logic, .dup, .mrs_fp, .mrs_nzcv, .mrs_k, .fmov1, .fimm, .pauth_nop, .xpac => true,
                    else => false,
                };
            }
            if (atomic.decode(raw) != null or xzrLoad(o) != null) break :blk false;
            if (vec.decode(raw)) |v| {
                if (!vec.enabled(e, v)) break :blk false;
                break :blk switch (v.k) {
                    .bin, .mla, .shlreg, .cmtst, .cmhu64, .bsl, .un, .cmz, .shift, .sra, .shll, .narrow, .shuf, .tbl, .across, .pair, .paird, .long, .immlog, .smov, .addlv, .addlp, .abd, .abdl, .halve, .clz, .rbit, .pmul, .rshr, .rsra, .rshrn, .hnarrow, .mul8, .urhadd32, .shlreg_bh, .rshlreg => v.feat == null,
                    else => false,
                };
            }
            break :blk false;
        },
    };
}

/// Registers and flags guaranteed to be unconditionally overwritten by entry_ops
/// before any read, fault, branch, or generic call. Safe to skip in entry prologue.
pub fn entryKilled(e: *Emit, entry_ops: []const Op) Use {
    var seen_read: Use = .{};
    var killed: Use = .{};
    for (entry_ops) |o| {
        if (!isPureEntryOp(e, o)) break;
        const ou = usage(o);
        seen_read.read |= ou.read;
        seen_read.vread |= ou.vread;
        seen_read.tpidr_read = seen_read.tpidr_read or ou.tpidr_read;
        seen_read.flags_read = seen_read.flags_read or ou.flags_read;
        killed.write |= ou.write & ~seen_read.read;
        killed.vwrite |= ou.vwrite & ~seen_read.vread;
        if (ou.tpidr_write and !seen_read.tpidr_read) killed.tpidr_write = true;
        if (ou.flags_write and !seen_read.flags_read) killed.flags_write = true;
    }
    return killed;
}

pub fn prologueWithSkip(e: *Emit, use: Use, skip: Use) void {
    const live = (use.read | use.write) & ~skip.write;
    for (0..32) |s| {
        if (live & (@as(u32, 1) << @intCast(s)) != 0) load(e, W.i64_load, 3, @intCast(s), cm.local(@intCast(s)));
    }
    const vlive = (use.vread | use.vwrite) & ~skip.vwrite;
    for (0..32) |n| {
        if (vlive & (@as(u32, 1) << @intCast(n)) != 0) cm.loadV(e, @intCast(n));
    }
    if ((use.tpidr_read or use.tpidr_write) and !skip.tpidr_write) load(e, W.i64_load, 3, O.tpidr_slot, cm.local(O.tpidr_slot));
    // regs.nzcv is the low half of its slot (fpcr the high half).
    if ((use.flags_read or use.flags_write) and !skip.flags_write) load(e, W.i64_load32_u, 2, O.nzcv_slot, cm.l_nzcv);
    mem.initModule(e);
}

pub fn prologue(e: *Emit, use: Use) void {
    prologueWithSkip(e, use, .{});
}'''),
    ])

    edit('src/emu/jitcore.zig', [
        ('''            if (@hasDecl(I, "preGuard")) I.preGuard(&e, use);
            I.prologue(&e, use);''',
         '''            if (@hasDecl(I, "preGuard")) I.preGuard(&e, use);
            if (comptime @hasDecl(I, "entryKilled")) {
                var skip = I.entryKilled(&e, all[0..u]);
                if (rg) |r| {
                    for (1..r.n) |m| {
                        if (skip.write == 0 and skip.vwrite == 0 and !skip.tpidr_write and !skip.flags_write) break;
                        const m_all = I.ops(cpu, r.block(m));
                        var mu: usize = 0;
                        while (mu < m_all.len and I.supported(m_all[mu])) mu += 1;
                        const mk = I.entryKilled(&e, m_all[0..mu]);
                        skip.write &= mk.write;
                        skip.vwrite &= mk.vwrite;
                        skip.tpidr_write = skip.tpidr_write and mk.tpidr_write;
                        skip.flags_write = skip.flags_write and mk.flags_write;
                    }
                }
                I.prologueWithSkip(&e, use, skip);
            } else {
                I.prologue(&e, use);
            }'''),
    ])


# ---------------------------------------------------------------------------
# 3. Compact Stage 2 -> Stage 1 slot_ic[own] Promotion in chainOut
# ---------------------------------------------------------------------------
if OPT_SIC_PROMOTE:
    edit('src/emu/jitcore.zig', [
        ('''                // Stage 1: I.l_va = cpu + sic_off + (own << 5)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                e.k64(5);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.tee(I.l_va);''',
         '''                // Stage 1: I.l_va = I.l_e = cpu + sic_off + (own << 5)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                e.k64(5);
                e.op(W.i64_shl);
                e.op(W.i64_add);
                e.tee(I.l_e);
                e.tee(I.l_va);'''),
        ('''                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "epoch"));
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, ce_off);
                e.op(W.i64_eq);
                e.op(W.br_if);
                e.uleb(1); // ic_hit
                e.close();
                e.op(W.br);''',
         '''                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "epoch"));
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, ce_off);
                e.op(W.i64_eq);
                e.open(W.@"if", W.void_t);
                // Promote warm Stage 2 chain_cache hit into L1 slot_ic[own] (32 B).
                if (e.simd) {
                    inline for (.{ 0, 16 }) |off| {
                        e.get(I.l_e);
                        e.addr();
                        e.get(I.l_va);
                        e.addr();
                        e.ops(&.{ 0xfd, 0x00 }); // v128.load
                        e.uleb(3);
                        e.uleb(off);
                        e.ops(&.{ 0xfd, 0x0b }); // v128.store
                        e.uleb(3);
                        e.uleb(off);
                    }
                } else {
                    inline for (.{ 0, 8, 16, 24 }) |off| {
                        e.get(I.l_e);
                        e.addr();
                        e.get(I.l_va);
                        e.addr();
                        e.mem(W.i64_load, 3, off);
                        e.mem(W.i64_store, 3, off);
                    }
                }
                e.op(W.br);
                e.uleb(2); // ic_hit
                e.close();
                e.close();
                e.op(W.br);'''),
    ])


# 4. Append v9 JIT unit + lockstep tests
test_file = Path('kw-v9-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v9-opt (scalar_fp={OPT_SCALAR_FP}, dead_prologue={OPT_DEAD_PROLOGUE}, sic_promote={OPT_SIC_PROMOTE}) to {target}')
