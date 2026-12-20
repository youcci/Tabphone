# SPDX-License-Identifier: GPL-2.0-or-later
"""Layer direct-mapped chain_cache (O(1) chain_epoch invalidation across all TLB/SMC/nursery/mark/slot paths) onto kw-v4-fp16."""
from pathlib import Path
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v4-fp16.py', str(target)], check=True)

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# 1. src/emu/kwemu.zig: bump chain_epoch on every exec-TLB flush/invalidation/retire/SMC
edit('src/emu/kwemu.zig', [
    ('''        // Keep this freestanding. The kernel does not import memset.
        const words: [*]volatile u64 = &self.priv.exec_sets;
        for (0..self.priv.exec_sets.len) |i| words[i] = 0;
    }''',
     '''        // Keep this freestanding. The kernel does not import memset.
        const words: [*]volatile u64 = &self.priv.exec_sets;
        for (0..self.priv.exec_sets.len) |i| words[i] = 0;
        if (jc.enabled) jc.invalidateChain(self);
    }'''),
    ('''            if (vpn == last) break;
        }
        if (rmap_check) self.rmapCheck();''',
     '''            if (vpn == last) break;
        }
        if (jc.enabled) jc.invalidateChain(self);
        if (rmap_check) self.rmapCheck();'''),
    ('''    pub fn retireAll(self: *Cpu) void {
        gx(self, Gx.retire_all, 1);''',
     '''    pub fn retireAll(self: *Cpu) void {
        gx(self, Gx.retire_all, 1);
        if (jc.enabled) jc.invalidateChain(self);'''),
    ('''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        const va = untag(addr);
        gx(self, Gx.ic_inval, 1);''',
     '''    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        const va = untag(addr);
        gx(self, Gx.ic_inval, 1);
        if (jc.enabled) jc.invalidateChain(self);'''),
    ('''    pub fn retireTag(self: *Cpu, tag: u64) void {
        comptime std.debug.assert(nmarks / mark_ways <= 1 << 20);
        gx(self, Gx.remote_tags, 1);''',
     '''    pub fn retireTag(self: *Cpu, tag: u64) void {
        comptime std.debug.assert(nmarks / mark_ways <= 1 << 20);
        gx(self, Gx.remote_tags, 1);
        if (jc.enabled) jc.invalidateChain(self);'''),
    ('''    fn unmarkPage(self: *Cpu, page: u64) void {
        var it: ExecSets = .{};''',
     '''    fn unmarkPage(self: *Cpu, page: u64) void {
        if (jc.enabled) jc.invalidateChain(self);
        var it: ExecSets = .{};'''),
    ('''        gx(self, Gx.mark_drops, 1);
        m.* = .{ .key = 0, .mask = 0 };''',
     '''        gx(self, Gx.mark_drops, 1);
        if (jc.enabled) jc.invalidateChain(self);
        m.* = .{ .key = 0, .mask = 0 };'''),
    ('''    pub fn resetCache(self: *Cpu) void {
        count(self, "resets", 1);''',
     '''    pub fn resetCache(self: *Cpu) void {
        count(self, "resets", 1);
        if (jc.enabled) jc.invalidateChain(self);'''),
    ('''    pub noinline fn resetNursery(self: *Cpu) void {
        count(self, "resets", 1);''',
     '''    pub noinline fn resetNursery(self: *Cpu) void {
        count(self, "resets", 1);
        if (jc.enabled) jc.invalidateChain(self);'''),
])

# 2. src/emu/jitcore.zig: direct-mapped chain_cache (O(1) chain_epoch invalidation), keeping 16-member / 32 KiB fast compile bounds
edit('src/emu/jitcore.zig', [
    ('pub const max_members = 16;',
     '''pub const max_members = 16;
pub const chain_cache_bits = 12;
pub const chain_cache_n = 1 << chain_cache_bits;
pub const ChainEntry = extern struct {
    pc: u64,
    epoch: u64,
    block_off: u32,
    tbl_idx: u32,
    slot: u16,
    ninsn: u16,
    _pad: u32 = 0,
};'''),
    ('''    /// Set by `enter`: the entered block; on return, the block the result
    /// code refers to (a region stores the member it left from).
    cur: u64,''',
     '''    /// Set by `enter`: the entered block; on return, the block the result
    /// code refers to (a region stores the member it left from).
    cur: u64,
    /// Monotonic epoch validating chain_cache entries (O(1) invalidation).
    chain_epoch: u64,
    /// Direct-mapped fast indirect-branch/chain cache (4096 x 32 B = 128 KiB).
    chain_cache: [chain_cache_n]ChainEntry,'''),
    ('''    askHost(st);
}''',
     '''    st.chain_epoch +%= 1;
    if (st.chain_epoch == 0) st.chain_epoch = 1;
    askHost(st);
}'''),
    ('''pub fn init(cpu: *Cpu) void {
    const st = &cpu.priv.jit;
    askHost(st);''',
     '''pub inline fn invalidateChain(cpu: *Cpu) void {
    const e = cpu.priv.jit.chain_epoch +% 1;
    cpu.priv.jit.chain_epoch = if (e == 0) 1 else e;
}

inline fn chainIndex(pc: u64) usize {
    return @intCast(((pc >> 2) ^ (pc >> 14)) & (chain_cache_n - 1));
}

pub fn init(cpu: *Cpu) void {
    const st = &cpu.priv.jit;
    st.chain_epoch = 1;
    askHost(st);'''),
    ('''    st.owner[i] = 0;
    kw_host_jit_free(tableSlot(i));
    st.frees += 1;
}''',
     '''    st.owner[i] = 0;
    invalidateChain(cpu);
    kw_host_jit_free(tableSlot(i));
    st.frees += 1;
}'''),
    ('''noinline fn dropMember(cpu: *Cpu, b: *Block, why: Why) void {
    const i = b.jx.st & slot_mask;
    const me: u32 = blockIndex(cpu, b) + 1;
    b.jx.st = never;''',
     '''noinline fn dropMember(cpu: *Cpu, b: *Block, why: Why) void {
    const i = b.jx.st & slot_mask;
    const me: u32 = blockIndex(cpu, b) + 1;
    b.jx.st = never;
    invalidateChain(cpu);'''),
    ('''pub noinline fn enter(cpu: *Cpu, b: *Block, x: [*]u64, jl: u64) u64 {
    const s = b.jx.st;
    b.jx.st = s | ref_bit; // referenced (clock)
    cpu.priv.jit.entries += 1;
    cpu.priv.jit.cur = @intFromPtr(b);
    cpu.priv.jit.cur_slot = s & slot_mask;
    const irqp: u64 = if (cpu.irq_pending) |p| @intFromPtr(p) else @intFromPtr(&cpu.priv.jit.zero);
    return pool[s & slot_mask](@intFromPtr(x), @intFromPtr(cpu), irqp, jl);
}''',
     '''pub noinline fn enter(cpu: *Cpu, b: *Block, x: [*]u64, jl: u64) u64 {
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
    }
    const irqp: u64 = if (cpu.irq_pending) |p| @intFromPtr(p) else @intFromPtr(&cpu.priv.jit.zero);
    return pool[slot](@intFromPtr(x), @intFromPtr(cpu), irqp, jl);
}'''),
    ('''                e.open(W.block, W.void_t); // leave: return to run
                e.open(W.block, W.void_t); // hit: l_e + blocks_off is the block
                e.lookupFast(lt);
                e.op(W.br);
                e.uleb(1); // leave
                e.close(); // hit''',
     '''                const cc_off = jit_off + @offsetOf(State, "chain_cache");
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
                e.open(W.block, W.void_t); // hit: l_e + blocks_off is the block
                e.lookupFast(lt);
                e.op(W.br);
                e.uleb(1); // leave
                e.close(); // hit'''),
    ('''                e.get(l_x);
                e.get(l_cpu);
                e.get(l_irq);
                e.get(l_jl);
                // table index: slot_base + slot_off[st & slot_mask]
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
                if (e.mem32) e.op(W.i32_wrap);
                e.op(0x13); // return_call_indirect''',
     '''                // Compute table index into own = slot_base + slot_off[st & slot_mask]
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
                e.get(own);
                if (e.mem32) e.op(W.i32_wrap);
                e.op(0x13); // return_call_indirect'''),
])

# 3. Append chain_cache unit & invalidation tests
with (target / 'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n' + Path('kw-v4-chain-test.zig').read_text())
