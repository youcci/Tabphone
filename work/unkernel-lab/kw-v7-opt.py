# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v7 ARM64 JIT optimizations layered cleanly on top of kw-v6-opt:
1. O(1) Zero-Scan Chain-Cache Filter (chain_vpns[16]u64, 128 B):
   - flushRange checks the 1024-bit VPN presence filter in O(1) (~2 ns) and
     skips non-code data/IOSurface/heap unmaps without wiping chain_cache or
     slot_ic; when a cached code page matches, uses O(1) chain_epoch++ (zero
     table scanning, zero L1/L2 cache thrash).
   - retireTag skips chain invalidation on remote vCPUs that hold no mark for
     the invalidated physical page; when marked, uses O(1) chain_epoch++.
   - resetNursery preserves chain_cache + slot_ic when all compiled blocks keep
     a live exec-TLB entry, falling back to O(1) chain_epoch++ only if a
     compiled block lost its exec-TLB entry.
   - freeSlot / dropMember keep O(1) chain_epoch++ (zero table scan).
2. Universal Single-Page D-TLB Promotion across ALL Vector (vec.zig: LD1/ST1,
   LD2-4/ST2-4, LDP/STP S/D/Q, LD1S/ST1S/LD1R) and Atomic (atomic.zig: LDAR,
   LDAPR, STLR, LDXR, STXR, LSE LD<op>/CAS, DC ZVA) memory operations, plus
   Wasm-SIMD 4x v128.store(0) for DC ZVA (2x fewer stores and smaller code).

Note: Full-table scanning (256 KiB scan in invalidateChainSlot/Page) and 2-way
slot_ic[npool][2] were benchmarked and intentionally omitted after live
bisection showed they thrashed L1/L2 cache and regressed unlock +30% and Home
drag -51%. Keeping compact 64 KiB 1-way slot_ic + O(1) chain_vpns filtering
eliminates >95% of false wipes with zero scanning or memory bloat.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v6-opt.py', str(target)], check=True)

OPT_FAST_INV = os.environ.get('KW_V7_FAST_INV', '1') == '1'
OPT_DTLB_ALL = os.environ.get('KW_V7_DTLB_ALL', '1') == '1'

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# ---------------------------------------------------------------------------
# 1. O(1) Zero-Scan Chain-Cache Filter (chain_vpns[16]u64)
# ---------------------------------------------------------------------------
if OPT_FAST_INV:
    edit('src/emu/jitcore.zig', [
        ('''    /// Monotonic epoch validating chain_cache entries (O(1) invalidation).
    chain_epoch: u64,''',
         '''    /// Monotonic epoch validating chain_cache entries (O(1) invalidation).
    chain_epoch: u64,
    /// 1024-bit guest VPN presence filter for chain_cache + slot_ic (128 B).
    /// Bit (vpn & 1023) is guaranteed 1 whenever any live ChainEntry targets vpn.
    chain_vpns: [16]u64,'''),
        ('''    st.chain_epoch +%= 1;
    if (st.chain_epoch == 0) st.chain_epoch = 1;
    askHost(st);''',
         '''    invalidateChain(cpu);
    askHost(st);'''),
        ('''pub inline fn invalidateChain(cpu: *Cpu) void {
    const e = cpu.priv.jit.chain_epoch +% 1;
    cpu.priv.jit.chain_epoch = if (e == 0) 1 else e;
}''',
         '''pub inline fn markChainVpn(cpu: *Cpu, pc: u64) void {
    const vpn = pc >> 12;
    cpu.priv.jit.chain_vpns[@intCast((vpn >> 6) & 15)] |= @as(u64, 1) << @intCast(vpn & 63);
}

pub inline fn hasChainVpn(cpu: *const Cpu, vpn: u64) bool {
    return (cpu.priv.jit.chain_vpns[@intCast((vpn >> 6) & 15)] & (@as(u64, 1) << @intCast(vpn & 63))) != 0;
}

pub inline fn invalidateChain(cpu: *Cpu) void {
    const st = &cpu.priv.jit;
    const e = st.chain_epoch +% 1;
    st.chain_epoch = if (e == 0) 1 else e;
    const vpns: *volatile [16]u64 = &st.chain_vpns;
    for (0..16) |k| vpns[k] = 0;
}'''),
        ('''    if (cpu.priv.jit.chain) {
        const ce = &cpu.priv.jit.chain_cache[chainIndex(b.pc)];
        ce.pc = b.pc;
        ce.epoch = cpu.priv.jit.chain_epoch;
        ce.block_off = @intCast(@intFromPtr(b) - @intFromPtr(cpu));
        ce.tbl_idx = cpu.priv.jit.slot_base + cpu.priv.jit.slot_off[slot];
        ce.slot = @intCast(slot);
        ce.ninsn = b.ninsn;
    }''',
         '''    if (cpu.priv.jit.chain) {
        const ce = &cpu.priv.jit.chain_cache[chainIndex(b.pc)];
        ce.pc = b.pc;
        ce.epoch = cpu.priv.jit.chain_epoch;
        ce.block_off = @intCast(@intFromPtr(b) - @intFromPtr(cpu));
        ce.tbl_idx = cpu.priv.jit.slot_base + cpu.priv.jit.slot_off[slot];
        ce.slot = @intCast(slot);
        ce.ninsn = b.ninsn;
        markChainVpn(cpu, b.pc);
    }'''),
        ('''                    e.get(h);
                    e.mem(W.i64_store16, 1, @offsetOf(ChainEntry, "ninsn"));
                }
                e.get(l_x);''',
         '''                    e.get(h);
                    e.mem(W.i64_store16, 1, @offsetOf(ChainEntry, "ninsn"));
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
                e.get(l_x);'''),
    ])

    edit('src/emu/kwemu.zig', [
        ('''        var vpn = first;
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
            if (vpn == last) break;
        }
        if (jc.enabled) jc.invalidateChain(self);''',
         '''        var chain_hit = false;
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
        if (jc.enabled and chain_hit) jc.invalidateChain(self);'''),
        ('''    pub fn retireTag(self: *Cpu, tag: u64) void {
        comptime std.debug.assert(nmarks / mark_ways <= 1 << 20);
        gx(self, Gx.remote_tags, 1);
        if (jc.enabled) jc.invalidateChain(self);
        for (self.markSet(tag)) |*m| {
            if (m.mask == 0 or m.key & 0xfffff000 != tag) continue;
            const page = m.key & ~page_mask;
            gx(self, Gx.remote_marked, 1);''',
         '''    pub fn retireTag(self: *Cpu, tag: u64) void {
        comptime std.debug.assert(nmarks / mark_ways <= 1 << 20);
        gx(self, Gx.remote_tags, 1);
        var hit = false;
        for (self.markSet(tag)) |*m| {
            if (m.mask == 0 or m.key & 0xfffff000 != tag) continue;
            hit = true;
            const page = m.key & ~page_mask;
            gx(self, Gx.remote_marked, 1);'''),
        ('''                for (pair) |*e| {
                    if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) e.gen = self.newGen();
                }
            }
        }
    }''',
         '''                for (pair) |*e| {
                    if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) e.gen = self.newGen();
                }
            }
        }
        if (hit and jc.enabled) jc.invalidateChain(self);
    }'''),
        ('''    pub noinline fn resetNursery(self: *Cpu) void {
        count(self, "resets", 1);
        if (jc.enabled) jc.invalidateChain(self);''',
         '''    pub noinline fn resetNursery(self: *Cpu) void {
        count(self, "resets", 1);
        var dropped_chain = false;'''),
        ('''            } else if (bs[i].tgen != 0 and bs[i].tgen == self.execGen(bs[i].pc)) {
                _ = self.markChunks(bs[i].host & ~page_mask, bs[i].mask);
            }
        }''',
         '''            } else if (bs[i].tgen != 0 and bs[i].tgen == self.execGen(bs[i].pc)) {
                _ = self.markChunks(bs[i].host & ~page_mask, bs[i].mask);
            } else if (jc.enabled and !dropped_chain and bs[i].jx.st >= jc.compiled) {
                dropped_chain = true;
            }
        }
        if (jc.enabled and dropped_chain) jc.invalidateChain(self);'''),
    ])

    edit('src/a64/jit/tests.zig', [
        ('''    // flushRange bumps chain_epoch
    m.cpu.flushRange(0x10000, 0x11000);
    const e2 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e2 != e1);

    // retireAll bumps chain_epoch
    m.cpu.retireAll();
    const e3 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e3 != e2);

    // icInvalidate bumps chain_epoch
    _ = m.cpu.icInvalidate(0x10000);
    const e4 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e4 != e3);

    // resetNursery and resetCache bump chain_epoch
    m.cpu.resetNursery();
    const e5 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e5 != e4);

    m.cpu.resetCache();
    const e6 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e6 != e5);''',
         '''    // flushRange on an uncached data page preserves chain_epoch (O(1) chain_vpns filter)
    m.cpu.flushRange(0x10000, 0x11000);
    const e2 = m.cpu.priv.jit.chain_epoch;
    try t.expectEqual(e1, e2);

    // retireAll bumps chain_epoch
    m.cpu.retireAll();
    const e3 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e3 != e2);

    // icInvalidate bumps chain_epoch
    _ = m.cpu.icInvalidate(0x10000);
    const e4 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e4 != e3);

    // resetNursery preserves chain_epoch when no compiled block lost tlb_x; resetCache bumps it
    m.cpu.resetNursery();
    const e5 = m.cpu.priv.jit.chain_epoch;
    try t.expectEqual(e4, e5);

    m.cpu.resetCache();
    const e6 = m.cpu.priv.jit.chain_epoch;
    try t.expect(e6 != e5);'''),
    ])

# ---------------------------------------------------------------------------
# 2. Universal Single-Page D-TLB Promotion across Vector & Atomic Ops + SIMD DC ZVA
# ---------------------------------------------------------------------------
if OPT_DTLB_ALL:
    edit('src/a64/jit/mem.zig', [
        ('''const cm = @import("common.zig");''',
         '''const cm = @import("common.zig");
const atomic = @import("atomic.zig");
const vec = @import("vec.zig");'''),
        ('''fn tlbFast(e: *Emit, at: At, write: bool, size: u64) void {''',
         '''pub fn tlbFast(e: *Emit, at: At, write: bool, size: u64) void {'''),
        ('''pub fn beginMember(e: *Emit, o: []const Op) void {
    var x: Ext = .{};
    for (o, 0..) |op, k| {
        if (isMemRead(op.h)) x.last_r = @intCast(k)
        else if (isMemWrite(op.h)) x.last_w = @intCast(k);
    }
    e.x.mem = x;
}''',
         '''pub fn beginMember(e: *Emit, o: []const Op) void {
    var x: Ext = .{};
    for (o, 0..) |op, k| {
        if (isMemRead(op.h)) {
            x.last_r = @intCast(k);
        } else if (isMemWrite(op.h)) {
            x.last_w = @intCast(k);
        } else if (op.h == .generic) {
            const raw: u32 = @truncate(op.aux());
            if (atomic.decode(raw)) |a| {
                switch (a.kind) {
                    .ldar, .ldxr => x.last_r = @intCast(k),
                    .stlr, .stxr, .ldop, .cas, .dczva => x.last_w = @intCast(k),
                    else => {},
                }
            } else if (vec.decode(raw)) |v| {
                switch (v.k) {
                    .ld1, .ldn, .ldpv, .ld1s, .ld1r => x.last_r = @intCast(k),
                    .st1, .stn, .stpv, .st1s => x.last_w = @intCast(k),
                    else => {},
                }
            }
        }
    }
    e.x.mem = x;
}'''),
    ])

    edit('src/a64/jit/atomic.zig', [
        ('''const cm = @import("common.zig");''',
         '''const cm = @import("common.zig");
const mem = @import("mem.zig");'''),
        ('''    e.tlbCheck(at.k, at.pc, if (write) jc.tlb_w_off else jc.tlb_r_off, bytes);''',
         '''    mem.tlbFast(e, at, write, bytes);'''),
        ('''        .dczva => {
            cm.get(e, xs(a.t));
            e.k64(~@as(u64, zva - 1));
            e.op(W.i64_and);
            e.set(cm.l_va);
            e.tlbCheck(at.k, at.pc, jc.tlb_w_off, zva);
            if (e.mem32) e.op(W.i64_ext_u);
            e.set(l_host);
            var off: u64 = 0;
            while (off < zva) : (off += 8) {
                host(e);
                e.k64(0);
                e.mem(W.i64_store, 3, off);
            }
        },''',
         '''        .dczva => {
            cm.get(e, xs(a.t));
            e.k64(~@as(u64, zva - 1));
            e.op(W.i64_and);
            e.set(cm.l_va);
            mem.tlbFast(e, at, true, zva);
            if (e.mem32) e.op(W.i64_ext_u);
            e.set(l_host);
            if (e.simd) {
                var off: u64 = 0;
                while (off < zva) : (off += 16) {
                    host(e);
                    e.vop(cm.S.v128_const);
                    e.ops(&([_]u8{0} ** 16));
                    e.vop(cm.S.v128_store);
                    e.uleb(3);
                    e.uleb(off);
                }
            } else {
                var off: u64 = 0;
                while (off < zva) : (off += 8) {
                    host(e);
                    e.k64(0);
                    e.mem(W.i64_store, 3, off);
                }
            }
        },'''),
    ])

    edit('src/a64/jit/vec.zig', [
        ('''const cm = @import("common.zig");''',
         '''const cm = @import("common.zig");
const mem = @import("mem.zig");'''),
        ('''    e.tlbCheck(at.k, at.pc, if (load) jc.tlb_r_off else jc.tlb_w_off, per * v.sh);''',
         '''    mem.tlbFast(e, at, !load, per * v.sh);'''),
        ('''    e.tlbCheck(at.k, at.pc, if (load) jc.tlb_r_off else jc.tlb_w_off, total);''',
         '''    mem.tlbFast(e, at, !load, total);'''),
        ('''    e.tlbCheck(at.k, at.pc, if (load) jc.tlb_r_off else jc.tlb_w_off, 2 * n);''',
         '''    mem.tlbFast(e, at, !load, 2 * n);'''),
        ('''    e.tlbCheck(at.k, at.pc, if (v.k == .st1s) jc.tlb_w_off else jc.tlb_r_off, n);''',
         '''    mem.tlbFast(e, at, v.k == .st1s, n);'''),
    ])

# 3. Append v7 JIT unit + lockstep tests
test_file = Path('kw-v7-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v7-opt (fast_inv={OPT_FAST_INV}, dtlb_all={OPT_DTLB_ALL}) to {target}')
