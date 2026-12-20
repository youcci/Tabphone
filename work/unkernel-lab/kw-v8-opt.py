# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v8 ARM64 JIT optimizations layered cleanly on top of kw-v7-opt:
1. Filtered RET/RETAA/RETAB memberTail dispatch (branch.zig + generic.zig):
   - In compiled regions (up to 32 members), RET (BR X30) and arm64e RETAA/RETAB
     previously emitted up to 32 sequential 64-bit PC comparisons against every
     member in the region. Filter memberTail for RET/RETAA/RETAB to compare ONLY
     against actual call-return-site members in the region (b.end_pc of BL/BLR/
     BL_F/BLRAA/BLRAB, plus member 0), falling through to chainOut/RAS cleanly
     for all other targets. Shrinks Wasm module size and eliminates dead checks.
2. 16-Entry L1-Resident Circular Return-Address Stack (ras[16], 512 B):
   - Added to jit.State (validated O(1) by chain_epoch, zero extra invalidation
     cost).
   - On BL/BLR/BLRAA/BLRAB exits, push chain_cache[compile_const_hash(ret_pc)]
     onto ras[ras_top++ & 15] when live (zero runtime hash computation).
   - In chainOut for RET-bearing modules ONLY (0 bytes added to non-RET loops),
     check ras[(ras_top - 1) & 15] BEFORE slot_ic and L2 chain_cache, bypassing
     polymorphic callee slot_ic misses (objc_msgSend, malloc, free, swift_retain)
     in L1 cache without thrashing slot_ic.
3. Page-Targeted O(1) icInvalidate Filter (kwemu.zig):
   - In Cpu.icInvalidate(addr), skip jc.invalidateChain(self) when neither the
     VA VPN is set in chain_vpns nor the physical page is marked, preserving
     chain_cache, slot_ic, and RAS across unrelated WebKit JSC / dyld IC IVAU.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v7-opt.py', str(target)], check=True)

OPT_RET_FILTER = os.environ.get('KW_V8_RET_FILTER', '1') == '1'
# Measured ablation on iOS 24B156: inline 16-entry RAS inflated every BL/BLR/RET
# Wasm module, regressing firstGlass by +4.5 s. Keep disabled by default (opt-in via KW_V8_RAS=1).
OPT_RAS = os.environ.get('KW_V8_RAS', '0') == '1'
OPT_IC_FILTER = os.environ.get('KW_V8_IC_FILTER', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. Filtered RET/RETAA/RETAB memberTail + 16-Entry L1 RAS (branch + generic + emit + jitcore)
# ---------------------------------------------------------------------------
if OPT_RET_FILTER or OPT_RAS:
    edit('src/a64/jit/branch.zig', [
        ('''/// This family's part of the module's emission state (`e.x.branch`).
pub const Ext = struct {};''',
         '''/// This family's part of the module's emission state (`e.x.branch`).
pub const Ext = struct {
    has_ret: bool = false,
};

/// Return true if member `t` of `rg` is a call return site (or entry member 0).
pub fn isReturnSiteMember(rg: *const Region, t: usize) bool {
    if (t == 0) return true;
    const target_pc = rg.block(t).pc;
    for (0..rg.n) |m| {
        const mb = rg.block(m);
        const mops = jit.ops(rg.cpu, mb);
        if (mops.len == 0) continue;
        for (mops, 0..) |mo, k| {
            switch (mo.h) {
                .bl, .blr => if (mb.end_pc == target_pc) return true,
                .bl_f => if (link(mo) == target_pc) return true,
                .generic => if (gen.decode(mo.aux())) |f| {
                    if (f.kind == .pauth_br and f.q) {
                        const rpc = mb.pc +% (@as(u64, @intCast(k)) + 1) * 4;
                        if (rpc == target_pc or mb.end_pc == target_pc) return true;
                    }
                },
                else => {},
            }
        }
    }
    return false;
}

/// Push ret_pc's live ChainEntry from chain_cache onto the 16-entry L1 circular RAS (512 B).
pub fn rasPush(e: *Emit, ret_pc: u64) void {
    if (!e.chain) return;
    const jit_off = @offsetOf(kwemu.Cpu, "priv") + @offsetOf(@FieldType(kwemu.Cpu, "priv"), "jit");
    const cc_off = jit_off + @offsetOf(jc.State, "chain_cache");
    const ce_off = jit_off + @offsetOf(jc.State, "chain_epoch");
    const ras_off = jit_off + @offsetOf(jc.State, "ras");
    const rtop_off = jit_off + @offsetOf(jc.State, "ras_top");
    const cc_idx: u64 = ((ret_pc >> 2) ^ (ret_pc >> 14)) & (jc.chain_cache_n - 1);
    const src_off: u64 = cc_off + (cc_idx << 5);
    e.get(1);
    e.addr();
    e.mem(W.i64_load, 3, src_off + @offsetOf(jc.ChainEntry, "pc"));
    e.k64(ret_pc);
    e.op(W.i64_eq);
    e.open(W.@"if", W.void_t);
    e.get(1);
    e.addr();
    e.mem(W.i64_load, 3, src_off + @offsetOf(jc.ChainEntry, "epoch"));
    e.get(1);
    e.addr();
    e.mem(W.i64_load, 3, ce_off);
    e.op(W.i64_eq);
    e.open(W.@"if", W.void_t);
    e.get(1);
    e.addr();
    e.mem(W.i64_load32_u, 2, rtop_off);
    e.k64(15);
    e.op(W.i64_and);
    e.tee(cm.l_t);
    e.k64(5);
    e.op(W.i64_shl);
    e.k64(ras_off);
    e.op(W.i64_add);
    e.get(1);
    e.op(W.i64_add);
    e.set(cm.l_va);
    inline for (.{ 0, 8, 16, 24 }) |off| {
        e.get(cm.l_va);
        e.addr();
        e.get(1);
        e.addr();
        e.mem(W.i64_load, 3, src_off + off);
        e.mem(W.i64_store, 3, off);
    }
    e.get(1);
    e.addr();
    e.get(cm.l_t);
    e.k64(1);
    e.op(W.i64_add);
    e.k64(15);
    e.op(W.i64_and);
    e.mem(W.i64_store32, 2, rtop_off);
    e.close();
    e.close();
}'''),
    ])

if OPT_RAS:
    edit('src/a64/jit/branch.zig', [
        ('''        .b, .bl, .goto => {
            if (o.h == .bl) {
                e.k64(at.b.end_pc);
                cm.set(e, 30);
            }
            if (at.self_loop) e.backEdge(at.b) else e.exit(o.imm, jc.code_done);
        },
        .br, .blr => {
            jit.sync(e);
            // The target first: BLR X30 jumps to the old x30.
            cm.get(e, o.b);
            e.set(cm.l_npc);
            if (o.h == .blr) {
                e.k64(at.b.end_pc);
                cm.set(e, 30);
            }
            e.k64(jc.code_done);
            e.set(cm.l_code);
        },''',
         '''        .b, .bl, .goto => {
            if (o.h == .bl) {
                e.k64(at.b.end_pc);
                cm.set(e, 30);
                if (!at.self_loop) rasPush(e, at.b.end_pc);
            }
            if (at.self_loop) e.backEdge(at.b) else e.exit(o.imm, jc.code_done);
        },
        .br, .blr => {
            jit.sync(e);
            // The target first: BLR X30 jumps to the old x30.
            cm.get(e, o.b);
            e.set(cm.l_npc);
            if (o.h == .blr) {
                e.k64(at.b.end_pc);
                cm.set(e, 30);
                rasPush(e, at.b.end_pc);
            } else if (o.b == 30) {
                e.x.branch.has_ret = true;
            }
            e.k64(jc.code_done);
            e.set(cm.l_code);
        },'''),
    ])

if OPT_RET_FILTER:
    edit('src/a64/jit/branch.zig', [
        ('''        .br, .blr => for (0..rg.n) |t| e.targetIf(rg, t),''',
         '''        .br => {
            if (last.b == 30) {
                for (0..rg.n) |t| {
                    if (isReturnSiteMember(rg, t)) e.targetIf(rg, t);
                }
            } else {
                for (0..rg.n) |t| e.targetIf(rg, t);
            }
        },
        .blr => for (0..rg.n) |t| e.targetIf(rg, t),'''),
    ])

if OPT_RAS or OPT_RET_FILTER:
    edit('src/a64/jit/generic.zig', [
        ('''        .pauth_br => {
            // Note: tier.zig appends a synthetic .goto after every .generic terminator,
            // so we must branch out (or dispatch to a region member) directly here rather
            // than falling through into that .goto.
            jit.sync(e);
            cm.get(e, xs(f.n));
            e.set(cm.l_npc);
            if (f.q) {
                e.k64(at.pc +% 4);
                cm.set(e, 30);
            }
            e.k64(jc.code_done);
            e.set(cm.l_code);
            if (e.rg) |rg| {
                for (0..rg.n) |t| e.targetIf(rg, t);
                e.statInc(jc.Jx.region_out);''',
         '''        .pauth_br => {
            // Note: tier.zig appends a synthetic .goto after every .generic terminator,
            // so we must branch out (or dispatch to a region member) directly here rather
            // than falling through into that .goto.
            jit.sync(e);
            cm.get(e, xs(f.n));
            e.set(cm.l_npc);
            if (f.q) {
                e.k64(at.pc +% 4);
                cm.set(e, 30);''' + ('''
                jit.branch.rasPush(e, at.pc +% 4);''' if OPT_RAS else '') + '''
            } else if (f.n == 30) {''' + ('''
                e.x.branch.has_ret = true;''' if OPT_RAS else '') + '''
            }
            e.k64(jc.code_done);
            e.set(cm.l_code);
            if (e.rg) |rg| {''' + ('''
                if (!f.q and f.n == 30) {
                    for (0..rg.n) |t| {
                        if (jit.branch.isReturnSiteMember(rg, t)) e.targetIf(rg, t);
                    }
                } else {
                    for (0..rg.n) |t| e.targetIf(rg, t);
                }''' if OPT_RET_FILTER else '''
                for (0..rg.n) |t| e.targetIf(rg, t);''') + '''
                e.statInc(jc.Jx.region_out);'''),
    ])

if OPT_RAS:
    edit('src/a64/jit/emit.zig', [
        ('''pub const branch = @import("branch.zig");''',
         '''pub const branch = @import("branch.zig");

pub fn hasRet(e: *const Emit) bool {
    return e.x.branch.has_ret;
}'''),
    ])

    edit('src/emu/jitcore.zig', [
        ('''    /// Per-slot direct monomorphic inline cache (1024 x 32 B = 32 KiB, indexed by cur_slot).
    slot_ic: [npool]ChainEntry,''',
         '''    /// Per-slot direct monomorphic inline cache (2048 x 32 B = 64 KiB, indexed by cur_slot).
    slot_ic: [npool]ChainEntry,
    /// 16-entry L1-resident circular Return-Address Stack (512 B) for RET/RETAA/RETAB.
    ras_top: u32,
    ras: [16]ChainEntry,'''),
        ('''                // Stage 1: I.l_va = cpu + sic_off + (own << 5)''',
         '''                // Stage 0 (RET-bearing modules only): 16-entry L1 circular RAS (512 B)
                if (comptime @hasDecl(I, "hasRet")) {
                    if (I.hasRet(e)) {
                        const ras_off = jit_off + @offsetOf(State, "ras");
                        const rtop_off = jit_off + @offsetOf(State, "ras_top");
                        e.get(l_cpu);
                        e.addr();
                        e.mem(W.i64_load32_u, 2, rtop_off);
                        e.k64(15);
                        e.op(W.i64_add);
                        e.k64(15);
                        e.op(W.i64_and);
                        e.tee(h);
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.k64(ras_off);
                        e.op(W.i64_add);
                        e.get(l_cpu);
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
                        e.open(W.@"if", W.void_t);
                        e.get(l_cpu);
                        e.addr();
                        e.get(h);
                        e.mem(W.i64_store32, 2, rtop_off);
                        e.op(W.br);
                        e.uleb(2); // ic_hit
                        e.close();
                        e.close();
                    }
                }
                // Stage 1: I.l_va = cpu + sic_off + (own << 5)'''),
    ])

# ---------------------------------------------------------------------------
# 2. Page-Targeted O(1) icInvalidate Filter (kwemu.zig)
# ---------------------------------------------------------------------------
if OPT_IC_FILTER:
    edit('src/emu/kwemu.zig', [
        ('''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        const va = untag(addr);
        gx(self, Gx.ic_inval, 1);
        if (jc.enabled) jc.invalidateChain(self);
        const vpn = va >> page_shift;
        for (self.priv.tlb_x[2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2]) |*e| {
            if (e.tag == vpn and e.gen != 0) e.gen = self.newGen();
        }
        const physical = self.hostPageOf(va);
        if (physical) |page| {
            if (self.isMarked(page)) {
                var it: ExecSets = .{};
                while (it.next(self)) |pair| {
                    for (pair) |*e| {
                        if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) e.gen = self.newGen();
                    }
                }
            }
        }
        self.priv.smc = 1;
        return physical;
    }''',
         '''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        const va = untag(addr);
        gx(self, Gx.ic_inval, 1);
        const vpn = va >> page_shift;
        var chain_hit = jc.enabled and jc.hasChainVpn(self, vpn);
        for (self.priv.tlb_x[2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2]) |*e| {
            if (e.tag == vpn and e.gen != 0) e.gen = self.newGen();
        }
        const physical = self.hostPageOf(va);
        if (physical) |page| {
            if (self.isMarked(page)) {
                chain_hit = true;
                var it: ExecSets = .{};
                while (it.next(self)) |pair| {
                    for (pair) |*e| {
                        if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) e.gen = self.newGen();
                    }
                }
            }
        }
        if (jc.enabled and chain_hit) jc.invalidateChain(self);
        self.priv.smc = 1;
        return physical;
    }'''),
    ])

    edit('src/a64/jit/tests.zig', [
        ('''    // icInvalidate bumps chain_epoch
    _ = m.cpu.icInvalidate(0x10000);
    const e4 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e4 != e3);''',
         '''    // icInvalidate on an uncached/unmarked page preserves chain_epoch (v8 page-targeted filter)
    _ = m.cpu.icInvalidate(0x10000);
    const e4 = m.cpu.priv.jit.chain_epoch;
    try t.expectEqual(e3, e4);'''),
    ])

# 3. Append v8 JIT unit + lockstep tests
test_file = Path('kw-v8-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v8-opt (ret_filter={OPT_RET_FILTER}, ras={OPT_RAS}, ic_filter={OPT_IC_FILTER}) to {target}')
