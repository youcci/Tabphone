# SPDX-License-Identifier: GPL-2.0-or-later
"""Layer 8-bank generation-validated per-mm ASIDs + cross-process shared_gen onto kw-v3-isa."""
from pathlib import Path
import os
import subprocess
import sys

n_asids = int(os.environ.get('KW_ASIDS', '8'))
if n_asids == 8:
    dtlb_bits = 12
elif n_asids == 4:
    dtlb_bits = 13
else:
    raise ValueError(f'Unsupported KW_ASIDS={n_asids} (expected 4 or 8)')

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v3-isa.py', str(target)], check=True)

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# 1. include/kw_emu.h: 24 MiB KW_CPU_SIZE + ASID ABI functions
edit('include/kw_emu.h', [
    ('#define KW_CPU_SIZE (22 * 1024 * 1024)', '#define KW_CPU_SIZE (24 * 1024 * 1024)'),
    ('void kw_flush_tlb_range(struct kw_cpu *cpu, uint64_t start, uint64_t end);',
     '''void kw_flush_tlb_range(struct kw_cpu *cpu, uint64_t start, uint64_t end);

/* Switch address space with per-mm ASID caching (mm_id=0 drops bank 0 like kw_set_pgd). */
void kw_set_asid(struct kw_cpu *cpu, uint64_t pgd, uint64_t mm_id, uint64_t tlb_gen);
void kw_flush_asid(struct kw_cpu *cpu, uint64_t mm_id, uint64_t tlb_gen);
void kw_flush_asid_range(struct kw_cpu *cpu, uint64_t mm_id, uint64_t tlb_gen, uint64_t start, uint64_t end);'''),
])

# 2. src/emu/kwemu.zig: 8-bank ASID TLBs, unified WRmap, shared_gen, multi-bank SMC/nursery/marks
edit('src/emu/kwemu.zig', [
    ('pub const cpu_size: usize = 22 << 20;', 'pub const cpu_size: usize = 24 << 20;'),
    ('const dtlb_bits = 14;', f'const n_asids = {n_asids};\nconst dtlb_bits = {dtlb_bits};'),
    ('const WRmap = extern struct { head: [dtlb_n]u16, next: [dtlb_n]u16 };',
     '''const WRmap = extern struct { head: [dtlb_n]u16, next: [n_asids * dtlb_n]u16 };
const SharedGen = extern struct { vpn: u64, host: u64, gen: u64, _pad: u64 = 0 };
const shared_gen_n = 4096;'''),
    ('''    tlb_r: [dtlb_n]Tlb,
    tlb_w: [dtlb_n]Tlb,
    dlog: DLog,
    wrmap: WRmap,
    tlb_x: [2 * tlb_n]XTlb,
    exec_sets: [tlb_n / 64]u64,''',
     '''    active_asid: u32,
    _asid_pad: u32,
    asid_tick: u64,
    active_tlb_r: u64,
    active_tlb_w: u64,
    active_tlb_x: u64,
    asid_mm: [n_asids]u64,
    asid_gen: [n_asids]u64,
    asid_use: [n_asids]u64,
    tlb_r: [n_asids][dtlb_n]Tlb,
    tlb_w: [n_asids][dtlb_n]Tlb,
    dlog: [n_asids]DLog,
    wrmap: WRmap,
    tlb_x: [n_asids][2 * tlb_n]XTlb,
    exec_sets: [n_asids][tlb_n / 64]u64,
    shared_gen: [shared_gen_n]SharedGen,'''),
    # ExecSets + flushExec + flushAll + flushRange + retireAll + icInvalidate + retireTag + hostPageOf + readFast/writeFast
    ('''    const ExecSets = struct {
        group: usize = 0,
        remaining: u64 = 0,

        inline fn next(it: *ExecSets, cpu: *Cpu) ?*[2]XTlb {
            while (it.remaining == 0) {
                if (it.group == cpu.priv.exec_sets.len) return null;
                it.remaining = cpu.priv.exec_sets[it.group];
                it.group += 1;
            }
            const i = (it.group - 1) * 64 + @ctz(it.remaining);
            it.remaining &= it.remaining - 1;
            return cpu.priv.tlb_x[2 * i ..][0..2];
        }
    };

    fn flushExec(self: *Cpu) void {
        var it: ExecSets = .{};
        while (it.next(self)) |pair| {
            for (pair) |*x| {
                x.tag = invalid_tag;
                x.gen = 0;
            }
        }
        // Keep this freestanding. The kernel does not import memset.
        const words: [*]volatile u64 = &self.priv.exec_sets;
        for (0..self.priv.exec_sets.len) |i| words[i] = 0;
    }

    pub fn flushAll(self: *Cpu) void {
        const d = &self.priv.dlog;
        if (d.n <= dlog_len) {
            // Every valid data-TLB entry was logged at its fill, so clearing
            // the logged ones clears them all, and emptying the reverse-map
            // bucket of each logged write entry that is still valid empties
            // every chain.
            for (d.e[0..@intCast(d.n)]) |x| {
                const i: usize = x & 0x7fff;
                if (x >> 15 != 0) {
                    self.rmapEmpty(i);
                    self.priv.tlb_w[i].tag = invalid_tag;
                } else self.priv.tlb_r[i].tag = invalid_tag;
            }
        } else {
            // Volatile stores: keep LLVM from turning this into a memset call.
            inline for (.{ &self.priv.tlb_r, &self.priv.tlb_w }) |tlb| {
                const p: [*]volatile Tlb = tlb;
                for (0..dtlb_n) |i| p[i].tag = invalid_tag;
            }
            const h: [*]volatile u16 = &self.priv.wrmap.head;
            for (0..dtlb_n) |i| h[i] = 0;
        }
        d.n = 0;
        self.flushExec();
        if (rmap_check) self.rmapCheck();
    }

    pub fn flushRange(self: *Cpu, start: u64, end: u64) void {
        if (end <= start) return;
        const first = start >> page_shift;
        const last = (end - 1) >> page_shift;
        if (last - first >= 256) return self.flushAll();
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
            if (vpn == last) break;
        }
        if (rmap_check) self.rmapCheck();
    }

    /// Retire every exec-TLB generation: each block is revalidated (same
    /// pc, host address and raw bits) before it runs again. Decoded code
    /// stays in the arena, so blocks that did not change cost one compare
    /// of their raw words.
    pub fn retireAll(self: *Cpu) void {
        gx(self, Gx.retire_all, 1);
        var it: ExecSets = .{};
        while (it.next(self)) |pair| {
            for (pair) |*e| {
                if (e.gen != 0) e.gen = self.newGen();
            }
        }
    }

    /// A64 IC IVAU (by VA, to the point of unification; the I-cache is PIPT
    /// as CTR_EL0 says): retire the generations of every exec mapping of
    /// the physical page that holds `va`, and end the running block
    /// (`smc`). Cheap when that page holds no decoded code (the code-page
    /// filter says so): new code written for the first time costs only the
    /// two exec-TLB ways of va's own page. No permission check and no fault
    /// (an unmapped va has no decoded code that could still be trusted: its
    /// unmap was flushed). Its top byte is ignored, as a data address's.
    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        const va = untag(addr);
        gx(self, Gx.ic_inval, 1);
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
     '''    pub inline fn syncActivePtrs(self: *Cpu) void {
        const a: usize = self.priv.active_asid;
        self.priv.active_tlb_r = @intFromPtr(&self.priv.tlb_r[a]);
        self.priv.active_tlb_w = @intFromPtr(&self.priv.tlb_w[a]);
        self.priv.active_tlb_x = @intFromPtr(&self.priv.tlb_x[a]);
    }

    inline fn sgIdx(host_page: u64) usize {
        return @intCast((host_page >> page_shift) & (shared_gen_n - 1));
    }

    inline fn clearSharedGenPage(self: *Cpu, host_page: u64) void {
        const sg = &self.priv.shared_gen[sgIdx(host_page)];
        if (sg.host == host_page) sg.gen = 0;
    }

    fn clearSharedGenAll(self: *Cpu) void {
        const sgs: [*]volatile SharedGen = &self.priv.shared_gen;
        for (0..shared_gen_n) |i| sgs[i].gen = 0;
    }

    const ExecSets = struct {
        bank: usize,
        group: usize = 0,
        remaining: u64 = 0,

        inline fn next(it: *ExecSets, cpu: *Cpu) ?*[2]XTlb {
            while (it.remaining == 0) {
                if (it.group == cpu.priv.exec_sets[it.bank].len) return null;
                it.remaining = cpu.priv.exec_sets[it.bank][it.group];
                it.group += 1;
            }
            const i = (it.group - 1) * 64 + @ctz(it.remaining);
            it.remaining &= it.remaining - 1;
            return cpu.priv.tlb_x[it.bank][2 * i ..][0..2];
        }
    };

    fn flushExecBank(self: *Cpu, bank: usize, clear_shared: bool) void {
        var it: ExecSets = .{ .bank = bank };
        while (it.next(self)) |pair| {
            for (pair) |*x| {
                if (clear_shared and x.gen != 0 and x.tag != invalid_tag) {
                    self.clearSharedGenPage((x.tag << page_shift) +% x.add);
                }
                x.tag = invalid_tag;
                x.gen = 0;
            }
        }
        const words: [*]volatile u64 = &self.priv.exec_sets[bank];
        for (0..self.priv.exec_sets[bank].len) |i| words[i] = 0;
    }

    pub fn flushBank(self: *Cpu, bank: usize, clear_shared: bool) void {
        const d = &self.priv.dlog[bank];
        if (d.n <= dlog_len) {
            for (d.e[0..@intCast(d.n)]) |x| {
                const i: usize = x & 0x7fff;
                if (x >> 15 != 0) {
                    if (self.priv.tlb_w[bank][i].tag != invalid_tag) {
                        self.rmapUnlink(bank, i);
                        self.priv.tlb_w[bank][i].tag = invalid_tag;
                    }
                } else self.priv.tlb_r[bank][i].tag = invalid_tag;
            }
        } else {
            const pr: [*]volatile Tlb = &self.priv.tlb_r[bank];
            for (0..dtlb_n) |i| pr[i].tag = invalid_tag;
            for (0..dtlb_n) |i| {
                if (self.priv.tlb_w[bank][i].tag != invalid_tag) {
                    self.rmapUnlink(bank, i);
                    self.priv.tlb_w[bank][i].tag = invalid_tag;
                }
            }
        }
        d.n = 0;
        self.flushExecBank(bank, clear_shared);
        if (rmap_check) self.rmapCheck();
    }

    pub fn flushAll(self: *Cpu) void {
        for (0..n_asids) |bank| {
            const d = &self.priv.dlog[bank];
            if (d.n <= dlog_len) {
                for (d.e[0..@intCast(d.n)]) |x| {
                    const i: usize = x & 0x7fff;
                    if (x >> 15 != 0) {
                        self.priv.tlb_w[bank][i].tag = invalid_tag;
                    } else self.priv.tlb_r[bank][i].tag = invalid_tag;
                }
            } else {
                const pr: [*]volatile Tlb = &self.priv.tlb_r[bank];
                const pw: [*]volatile Tlb = &self.priv.tlb_w[bank];
                for (0..dtlb_n) |i| {
                    pr[i].tag = invalid_tag;
                    pw[i].tag = invalid_tag;
                }
            }
            d.n = 0;
            self.flushExecBank(bank, false);
        }
        const h: [*]volatile u16 = &self.priv.wrmap.head;
        for (0..dtlb_n) |i| h[i] = 0;
        self.clearSharedGenAll();
        if (rmap_check) self.rmapCheck();
    }

    pub fn flushRangeBank(self: *Cpu, bank: usize, start: u64, end: u64) void {
        if (end <= start) return;
        const first = start >> page_shift;
        const last = (end - 1) >> page_shift;
        if (last - first >= 256) return self.flushBank(bank, true);
        var vpn = first;
        while (true) : (vpn += 1) {
            const i: usize = @intCast(vpn & (tlb_n - 1));
            const d: usize = @intCast(vpn & (dtlb_n - 1));
            if (self.priv.tlb_r[bank][d].tag & vpn_untagged == vpn) self.priv.tlb_r[bank][d].tag = invalid_tag;
            if (self.priv.tlb_w[bank][d].tag & vpn_untagged == vpn) {
                self.rmapUnlink(bank, d);
                self.priv.tlb_w[bank][d].tag = invalid_tag;
            }
            for (self.priv.tlb_x[bank][2 * i ..][0..2]) |*x| {
                if (x.tag == vpn) {
                    if (x.gen != 0) self.clearSharedGenPage((vpn << page_shift) +% x.add);
                    x.tag = invalid_tag;
                    x.gen = 0;
                }
            }
            if (vpn == last) break;
        }
        if (rmap_check) self.rmapCheck();
    }

    pub fn flushRange(self: *Cpu, start: u64, end: u64) void {
        self.flushRangeBank(self.priv.active_asid, start, end);
    }

    pub fn findAsid(self: *Cpu, mm_id: u64) ?usize {
        if (mm_id == 0) return null;
        for (0..n_asids) |a| {
            if (self.priv.asid_mm[a] == mm_id) return a;
        }
        return null;
    }

    pub fn retireAll(self: *Cpu) void {
        gx(self, Gx.retire_all, 1);
        self.clearSharedGenAll();
        for (0..n_asids) |bank| {
            var it: ExecSets = .{ .bank = bank };
            while (it.next(self)) |pair| {
                for (pair) |*e| {
                    if (e.gen != 0) e.gen = self.newGen();
                }
            }
        }
    }

    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {
        const va = untag(addr);
        gx(self, Gx.ic_inval, 1);
        const vpn = va >> page_shift;
        const a: usize = self.priv.active_asid;
        for (self.priv.tlb_x[a][2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2]) |*e| {
            if (e.tag == vpn and e.gen != 0) {
                self.clearSharedGenPage((vpn << page_shift) +% e.add);
                e.gen = self.newGen();
            }
        }
        const physical = self.hostPageOf(va);
        if (physical) |page| {
            self.clearSharedGenPage(page);
            if (self.isMarked(page)) {
                for (0..n_asids) |bank| {
                    var it: ExecSets = .{ .bank = bank };
                    while (it.next(self)) |pair| {
                        for (pair) |*e| {
                            if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) e.gen = self.newGen();
                        }
                    }
                }
            }
        }
        self.priv.smc = 1;
        return physical;
    }'''),
    # retireTag
    ('''            gx(self, Gx.remote_marked, 1);
            var it: ExecSets = .{};
            while (it.next(self)) |pair| {
                for (pair) |*e| {
                    if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) e.gen = self.newGen();
                }
            }''',
     '''            gx(self, Gx.remote_marked, 1);
            self.clearSharedGenPage(page);
            for (0..n_asids) |bank| {
                var it: ExecSets = .{ .bank = bank };
                while (it.next(self)) |pair| {
                    for (pair) |*e| {
                        if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) e.gen = self.newGen();
                    }
                }
            }'''),
    # hostPageOf
    ('''        const vpn = va >> page_shift;
        const x = self.priv.tlb_x[2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2];
        for (x) |e| if (e.tag == vpn) return (vpn << page_shift) +% e.add;
        const r = self.priv.tlb_r[@intCast(vpn & (dtlb_n - 1))];''',
     '''        const vpn = va >> page_shift;
        const a: usize = self.priv.active_asid;
        const x = self.priv.tlb_x[a][2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2];
        for (x) |e| if (e.tag == vpn) return (vpn << page_shift) +% e.add;
        const r = self.priv.tlb_r[a][@intCast(vpn & (dtlb_n - 1))];'''),
    # readFast / writeFast
    ('''    pub inline fn readFast(self: *Cpu, va: u64, comptime len: u64) ?u64 {
        const e = &self.priv.tlb_r[@intCast((va >> page_shift) & (dtlb_n - 1))];
        return if (e.tag == (va +% (len - 1)) >> page_shift) va +% e.add else null;
    }
    /// Host address of `va` if the write TLB maps all `len` bytes from it
    /// within one page and the page holds no decoded code (else null: take
    /// the per-access path, which tracks stores into code).
    pub inline fn writeFast(self: *Cpu, va: u64, comptime len: u64) ?u64 {
        const e = &self.priv.tlb_w[@intCast((va >> page_shift) & (dtlb_n - 1))];''',
     '''    pub inline fn readFast(self: *Cpu, va: u64, comptime len: u64) ?u64 {
        const e = &self.priv.tlb_r[self.priv.active_asid][@intCast((va >> page_shift) & (dtlb_n - 1))];
        return if (e.tag == (va +% (len - 1)) >> page_shift) va +% e.add else null;
    }
    /// Host address of `va` if the write TLB maps all `len` bytes from it
    /// within one page and the page holds no decoded code (else null: take
    /// the per-access path, which tracks stores into code).
    pub inline fn writeFast(self: *Cpu, va: u64, comptime len: u64) ?u64 {
        const e = &self.priv.tlb_w[self.priv.active_asid][@intCast((va >> page_shift) & (dtlb_n - 1))];'''),
    # translate fills + shared_gen + logFill + readHost/execHost/execGen/writeHost + WRmap
    ('''        switch (access) {
            .read => {
                const d: u16 = @intCast(vpn & (dtlb_n - 1));
                self.priv.tlb_r[d] = .{ .tag = vpn, .add = add };
                self.logFill(d);
            },
            .write => {
                const d: u16 = @intCast(vpn & (dtlb_n - 1));
                if (self.priv.tlb_w[d].tag != invalid_tag) self.rmapUnlink(d);
                self.priv.tlb_w[d] = .{ .tag = if (self.isMarked(host)) vpn | code_flag else vpn, .add = add };
                self.rmapLink(d, host);
                if (rmap_check) self.rmapCheck();
                self.logFill(d | 0x8000);
            },
            .exec => {
                self.priv.exec_sets[i >> 6] |= @as(u64, 1) << @intCast(i & 63);
                const x = self.priv.tlb_x[2 * i ..][0..2];
                if (x[0].tag != invalid_tag) x[1] = x[0];
                x[0] = .{ .tag = vpn, .add = add, .gen = self.newGen() };
            },
        }
        return host;
    }

    /// Note a data-TLB fill (`DLog`).
    inline fn logFill(self: *Cpu, x: u16) void {
        const d = &self.priv.dlog;
        if (d.n < dlog_len) d.e[@intCast(d.n)] = x;
        if (d.n <= dlog_len) d.n += 1;
    }

    /// Top-byte-ignore (arm64 TBI0, which Linux sets for user space): a
    /// data address's bits 63..56 are replaced by bit 55 before it is
    /// walked (Android's scudo tags its chunk headers, and bionic its heap
    /// pointers when the kernel has the tagged address ABI).
    inline fn untag(va: u64) u64 {
        return @bitCast(@as(i64, @bitCast(va << 8)) >> 8);
    }

    /// Host address of `va` for a read (no straddle handling).
    inline fn readHost(self: *Cpu, va: u64) core.Error!u64 {
        const vpn = va >> page_shift;
        const e = &self.priv.tlb_r[@intCast(vpn & (dtlb_n - 1))];
        if (e.tag == vpn) return va +% e.add;
        return (try self.translate(va, .read)) + (va & page_mask);
    }

    /// Host address of `va` for an exec fetch.
    inline fn execHost(self: *Cpu, va: u64) core.Error!u64 {
        const vpn = va >> page_shift;
        const x = self.priv.tlb_x[2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2];
        if (x[0].tag == vpn) return va +% x[0].add;
        if (x[1].tag == vpn) return va +% x[1].add;
        return (try self.translate(va, .exec)) + (va & page_mask);
    }

    /// Generation of pc's exec-TLB entry (0 if it has none).
    inline fn execGen(self: *Cpu, pc: u64) u64 {
        const vpn = pc >> page_shift;
        const x = self.priv.tlb_x[2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2];
        return if (x[0].tag == vpn) x[0].gen else if (x[1].tag == vpn) x[1].gen else 0;
    }

    /// Generation of the exec-TLB entry of pc's page (0 if it has none).
    pub fn execGenOf(self: *Cpu, pc: u64) u64 {
        return self.execGen(pc);
    }

    /// Host address of `va` for a write of `len` bytes that stays in the
    /// page; handles stores into pages with decoded code.
    fn writeHost(self: *Cpu, va: u64, len: u64) core.Error!u64 {
        const vpn = va >> page_shift;
        const i: usize = @intCast(vpn & (dtlb_n - 1));
        const e = &self.priv.tlb_w[i];
        if (e.tag == vpn) return va +% e.add;
        if (e.tag != vpn | code_flag) _ = try self.translate(va, .write);
        const host = va +% e.add;
        if (e.tag & code_flag != 0 and !self.codeStore(host, len)) e.tag = vpn; // page has no code left
        return host;
    }

    // ---- write-TLB reverse map (`WRmap`) --------------------------------------

    inline fn rmapBucket(host_page: u64) usize {
        return @intCast((host_page >> page_shift) & (dtlb_n - 1));
    }

    /// Host page of write-TLB entry `e` (valid; the shift drops code_flag).
    inline fn wHostPage(e: Tlb) u64 {
        return (e.tag << page_shift) +% e.add;
    }

    /// Slot `i` was just filled with a mapping of host `page`'s page.
    inline fn rmapLink(self: *Cpu, i: usize, page: u64) void {
        const r = &self.priv.wrmap;
        const b = rmapBucket(page);
        r.next[i] = r.head[b];
        r.head[b] = @intCast(i + 1);
    }

    /// Take valid slot `i` out of its chain (before it is replaced or
    /// invalidated). Chains average under one entry per bucket.
    fn rmapUnlink(self: *Cpu, i: usize) void {
        const r = &self.priv.wrmap;
        var p: *u16 = &r.head[rmapBucket(wHostPage(self.priv.tlb_w[i]))];
        while (p.* != 0) : (p = &r.next[p.* - 1]) {
            if (p.* - 1 == i) {
                p.* = r.next[i];
                return;
            }
        }
        unreachable; // a valid entry is in the chain of its bucket
    }

    /// flushAll with the fill log: empty the chain that holds slot `i` if it
    /// is valid.
    inline fn rmapEmpty(self: *Cpu, i: usize) void {
        const e = self.priv.tlb_w[i];
        if (e.tag != invalid_tag) self.priv.wrmap.head[rmapBucket(wHostPage(e))] = 0;
    }

    /// Set code_flag on every write-TLB entry that maps host `page`.
    inline fn rmapFlag(self: *Cpu, page: u64) void {
        const r = &self.priv.wrmap;
        var p = r.head[rmapBucket(page)];
        while (p != 0) : (p = r.next[p - 1]) {
            const e = &self.priv.tlb_w[p - 1];
            if (e.tag & code_flag == 0 and wHostPage(e.*) == page) e.tag |= code_flag;
        }
    }

    /// Tests: the reverse map holds exactly the valid write entries, each in
    /// the chain of its bucket once, and no valid entry of a marked page
    /// lacks code_flag (the invariant of `markCode`).
    pub fn rmapCheck(self: *Cpu) void {
        const r = &self.priv.wrmap;
        var seen = [_]bool{false} ** dtlb_n;
        for (0..dtlb_n) |b| {
            var p = r.head[b];
            while (p != 0) : (p = r.next[p - 1]) {
                const i = p - 1;
                if (seen[i]) @panic("rmap: slot in two chains or a cycle");
                seen[i] = true;
                const e = self.priv.tlb_w[i];
                if (e.tag == invalid_tag) @panic("rmap: invalid entry in a chain");
                if (rmapBucket(wHostPage(e)) != b) @panic("rmap: entry in the wrong chain");
            }
        }
        for (self.priv.tlb_w, 0..) |e, i| {
            if (e.tag == invalid_tag) continue;
            if (!seen[i]) @panic("rmap: valid entry in no chain");
            if (e.tag & code_flag == 0 and self.isMarked(wHostPage(e))) @panic("rmap: marked page with an unflagged write entry");
        }
    }''',
     '''        const a: usize = self.priv.active_asid;
        switch (access) {
            .read => {
                const d: u16 = @intCast(vpn & (dtlb_n - 1));
                self.priv.tlb_r[a][d] = .{ .tag = vpn, .add = add };
                self.logFill(a, d);
            },
            .write => {
                const d: u16 = @intCast(vpn & (dtlb_n - 1));
                if (self.priv.tlb_w[a][d].tag != invalid_tag) self.rmapUnlink(a, d);
                self.priv.tlb_w[a][d] = .{ .tag = if (self.isMarked(host)) vpn | code_flag else vpn, .add = add };
                self.rmapLink(a, d, host);
                if (rmap_check) self.rmapCheck();
                self.logFill(a, d | 0x8000);
            },
            .exec => {
                self.priv.exec_sets[a][i >> 6] |= @as(u64, 1) << @intCast(i & 63);
                const x = self.priv.tlb_x[a][2 * i ..][0..2];
                if (x[0].tag != invalid_tag) x[1] = x[0];
                const sg = &self.priv.shared_gen[sgIdx(host)];
                const g = if (sg.gen != 0 and sg.vpn == vpn and sg.host == host)
                    sg.gen
                else blk: {
                    const ng = self.newGen();
                    sg.* = .{ .vpn = vpn, .host = host, .gen = ng };
                    break :blk ng;
                };
                x[0] = .{ .tag = vpn, .add = add, .gen = g };
            },
        }
        return host;
    }

    /// Note a data-TLB fill (`DLog`) in bank `a`.
    inline fn logFill(self: *Cpu, a: usize, x: u16) void {
        const d = &self.priv.dlog[a];
        if (d.n < dlog_len) d.e[@intCast(d.n)] = x;
        if (d.n <= dlog_len) d.n += 1;
    }

    inline fn untag(va: u64) u64 {
        return @bitCast(@as(i64, @bitCast(va << 8)) >> 8);
    }

    inline fn readHost(self: *Cpu, va: u64) core.Error!u64 {
        const vpn = va >> page_shift;
        const e = &self.priv.tlb_r[self.priv.active_asid][@intCast(vpn & (dtlb_n - 1))];
        if (e.tag == vpn) return va +% e.add;
        return (try self.translate(va, .read)) + (va & page_mask);
    }

    inline fn execHost(self: *Cpu, va: u64) core.Error!u64 {
        const vpn = va >> page_shift;
        const x = self.priv.tlb_x[self.priv.active_asid][2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2];
        if (x[0].tag == vpn) return va +% x[0].add;
        if (x[1].tag == vpn) return va +% x[1].add;
        return (try self.translate(va, .exec)) + (va & page_mask);
    }

    inline fn execGen(self: *Cpu, pc: u64) u64 {
        const vpn = pc >> page_shift;
        const x = self.priv.tlb_x[self.priv.active_asid][2 * @as(usize, @intCast(vpn & (tlb_n - 1))) ..][0..2];
        return if (x[0].tag == vpn) x[0].gen else if (x[1].tag == vpn) x[1].gen else 0;
    }

    inline fn execGenMatchesAny(self: *Cpu, pc: u64, tgen: u64) bool {
        if (tgen == 0 or tgen == no_tgen) return false;
        const vpn = pc >> page_shift;
        const base = 2 * @as(usize, @intCast(vpn & (tlb_n - 1)));
        for (0..n_asids) |bank| {
            const x = self.priv.tlb_x[bank][base..][0..2];
            if ((x[0].tag == vpn and x[0].gen == tgen) or (x[1].tag == vpn and x[1].gen == tgen)) return true;
        }
        return false;
    }

    pub fn execGenOf(self: *Cpu, pc: u64) u64 {
        return self.execGen(pc);
    }

    fn writeHost(self: *Cpu, va: u64, len: u64) core.Error!u64 {
        const vpn = va >> page_shift;
        const i: usize = @intCast(vpn & (dtlb_n - 1));
        const e = &self.priv.tlb_w[self.priv.active_asid][i];
        if (e.tag == vpn) return va +% e.add;
        if (e.tag != vpn | code_flag) _ = try self.translate(va, .write);
        const host = va +% e.add;
        if (e.tag & code_flag != 0 and !self.codeStore(host, len)) e.tag = vpn; // page has no code left
        return host;
    }

    // ---- write-TLB reverse map (`WRmap`, unified across all n_asids banks) ----

    inline fn rmapBucket(host_page: u64) usize {
        return @intCast((host_page >> page_shift) & (dtlb_n - 1));
    }

    inline fn wHostPage(e: Tlb) u64 {
        return (e.tag << page_shift) +% e.add;
    }

    inline fn wSlotPtr(self: *Cpu, s: usize) *Tlb {
        return &self.priv.tlb_w[s >> dtlb_bits][s & (dtlb_n - 1)];
    }

    inline fn rmapLink(self: *Cpu, bank: usize, d: usize, page: u64) void {
        const s = (bank << dtlb_bits) | d;
        const r = &self.priv.wrmap;
        const b = rmapBucket(page);
        r.next[s] = r.head[b];
        r.head[b] = @intCast(s + 1);
    }

    fn rmapUnlink(self: *Cpu, bank: usize, d: usize) void {
        const s = (bank << dtlb_bits) | d;
        const r = &self.priv.wrmap;
        var p: *u16 = &r.head[rmapBucket(wHostPage(self.priv.tlb_w[bank][d]))];
        while (p.* != 0) : (p = &r.next[p.* - 1]) {
            if (p.* - 1 == s) {
                p.* = r.next[s];
                return;
            }
        }
        unreachable;
    }

    inline fn rmapFlag(self: *Cpu, page: u64) void {
        const r = &self.priv.wrmap;
        var p = r.head[rmapBucket(page)];
        while (p != 0) : (p = r.next[p - 1]) {
            const e = self.wSlotPtr(p - 1);
            if (e.tag & code_flag == 0 and wHostPage(e.*) == page) e.tag |= code_flag;
        }
    }

    pub fn rmapCheck(self: *Cpu) void {
        const r = &self.priv.wrmap;
        var seen = [_]bool{false} ** (n_asids * dtlb_n);
        for (0..dtlb_n) |b| {
            var p = r.head[b];
            while (p != 0) : (p = r.next[p - 1]) {
                const s = p - 1;
                if (seen[s]) @panic("rmap: slot in two chains or a cycle");
                seen[s] = true;
                const e = self.wSlotPtr(s).*;
                if (e.tag == invalid_tag) @panic("rmap: invalid entry in a chain");
                if (rmapBucket(wHostPage(e)) != b) @panic("rmap: entry in the wrong chain");
            }
        }
        for (0..n_asids) |bank| {
            for (self.priv.tlb_w[bank], 0..) |e, i| {
                if (e.tag == invalid_tag) continue;
                const s = (bank << dtlb_bits) | i;
                if (!seen[s]) @panic("rmap: valid entry in no chain");
                if (e.tag & code_flag == 0 and self.isMarked(wHostPage(e))) @panic("rmap: marked page with an unflagged write entry");
            }
        }
    }'''),
    # unmarkPage, staleMarks, resetNursery
    ('''    fn unmarkPage(self: *Cpu, page: u64) void {
        var it: ExecSets = .{};
        while (it.next(self)) |pair| {
            for (pair) |*e| {
                if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) {
                    gx(self, Gx.cs_retired, 1);
                    e.gen = self.newGen();
                }
            }
        }
    }''',
     '''    fn unmarkPage(self: *Cpu, page: u64) void {
        self.clearSharedGenPage(page);
        for (0..n_asids) |bank| {
            var it: ExecSets = .{ .bank = bank };
            while (it.next(self)) |pair| {
                for (pair) |*e| {
                    if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) {
                        gx(self, Gx.cs_retired, 1);
                        e.gen = self.newGen();
                    }
                }
            }
        }
    }'''),
    ('''    noinline fn staleMarks(self: *Cpu, m: *Mark, page: u64) void {
        gx(self, Gx.miss_checks, 1);
        var it: ExecSets = .{};
        while (it.next(self)) |pair| {
            for (pair) |*e| {
                if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) {
                    m.key &= ~miss_bits;
                    return;
                }
            }
        }
        gx(self, Gx.mark_drops, 1);
        m.* = .{ .key = 0, .mask = 0 };
    }''',
     '''    noinline fn staleMarks(self: *Cpu, m: *Mark, page: u64) void {
        gx(self, Gx.miss_checks, 1);
        for (0..n_asids) |bank| {
            var it: ExecSets = .{ .bank = bank };
            while (it.next(self)) |pair| {
                for (pair) |*e| {
                    if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) {
                        m.key &= ~miss_bits;
                        return;
                    }
                }
            }
        }
        gx(self, Gx.mark_drops, 1);
        m.* = .{ .key = 0, .mask = 0 };
    }'''),
    ('} else if (bs[i].tgen != 0 and bs[i].tgen == self.execGen(bs[i].pc)) {',
     '} else if (self.execGenMatchesAny(bs[i].pc, bs[i].tgen)) {'),
    # load, storeChk, probe, lookupIn
    ('''    pub inline fn load(self: *Cpu, comptime T: type, va: u64) core.Error!T {
        const e = &self.priv.tlb_r[@intCast((va >> page_shift) & (dtlb_n - 1))];''',
     '''    pub inline fn load(self: *Cpu, comptime T: type, va: u64) core.Error!T {
        const e = &self.priv.tlb_r[self.priv.active_asid][@intCast((va >> page_shift) & (dtlb_n - 1))];'''),
    ('''    pub inline fn storeChk(self: *Cpu, comptime T: type, va: u64, v: T) core.Error!bool {
        const e = &self.priv.tlb_w[@intCast((va >> page_shift) & (dtlb_n - 1))];''',
     '''    pub inline fn storeChk(self: *Cpu, comptime T: type, va: u64, v: T) core.Error!bool {
        const e = &self.priv.tlb_w[self.priv.active_asid][@intCast((va >> page_shift) & (dtlb_n - 1))];'''),
    ('                if (self.priv.tlb_w[@intCast(vpn & (dtlb_n - 1))].tag & ~code_flag != vpn) _ = try self.translate(va, .write);',
     '                if (self.priv.tlb_w[self.priv.active_asid][@intCast(vpn & (dtlb_n - 1))].tag & ~code_flag != vpn) _ = try self.translate(va, .write);'),
    ('        const x = self.priv.tlb_x[2 * @as(usize, @intCast((pc >> page_shift) & (tlb_n - 1))) ..][0..2];',
     '        const x = self.priv.tlb_x[self.priv.active_asid][2 * @as(usize, @intCast((pc >> page_shift) & (tlb_n - 1))) ..][0..2];'),
    # cpuInit, setPgd, setAsid, flushAsid, flushAsidRange, hostReset
    ('''    cpu.priv.dlog.n = dlog_len + 1; // every entry may hold anything
    const initial: [*]volatile u64 = &cpu.priv.exec_sets;
    for (0..cpu.priv.exec_sets.len) |i| initial[i] = std.math.maxInt(u64);
    cpu.flushAll();
    cpu.resetCache();
    if (jc.enabled) jc.init(cpu);
}

pub fn setPgd(cpu: *Cpu, pgd: u64) void {
    cpu.pgd = pgd;
    cpu.flushAll();
    cpu.priv.hart.resv = core.no_resv;
}''',
     '''    for (0..n_asids) |bank| {
        cpu.priv.dlog[bank].n = dlog_len + 1;
        const initial: [*]volatile u64 = &cpu.priv.exec_sets[bank];
        for (0..cpu.priv.exec_sets[bank].len) |i| initial[i] = std.math.maxInt(u64);
    }
    cpu.priv.active_asid = 0;
    cpu.syncActivePtrs();
    cpu.flushAll();
    cpu.resetCache();
    if (jc.enabled) jc.init(cpu);
}

pub fn setPgd(cpu: *Cpu, pgd: u64) void {
    cpu.pgd = pgd;
    cpu.priv.active_asid = 0;
    cpu.priv.asid_mm[0] = 0;
    cpu.priv.asid_gen[0] = 0;
    cpu.syncActivePtrs();
    cpu.flushAll();
    cpu.priv.hart.resv = core.no_resv;
}

pub fn setAsid(cpu: *Cpu, pgd: u64, mm_id: u64, tlb_gen: u64) void {
    cpu.pgd = pgd;
    cpu.priv.hart.resv = core.no_resv;
    if (mm_id == 0) {
        cpu.priv.active_asid = 0;
        cpu.priv.asid_mm[0] = 0;
        cpu.priv.asid_gen[0] = 0;
        cpu.syncActivePtrs();
        cpu.flushBank(0, false);
        return;
    }
    cpu.priv.asid_tick += 1;
    const tick = cpu.priv.asid_tick;
    if (cpu.findAsid(mm_id)) |bank| {
        if (cpu.priv.asid_gen[bank] != tlb_gen) {
            cpu.flushBank(bank, true);
            cpu.priv.asid_gen[bank] = tlb_gen;
        }
        cpu.priv.active_asid = @intCast(bank);
        cpu.priv.asid_use[bank] = tick;
        cpu.syncActivePtrs();
        return;
    }
    // Allocate a bank: prefer empty, else LRU
    var victim: usize = 0;
    var best_use: u64 = std.math.maxInt(u64);
    for (0..n_asids) |a| {
        if (cpu.priv.asid_mm[a] == 0) {
            victim = a;
            break;
        }
        if (cpu.priv.asid_use[a] < best_use) {
            best_use = cpu.priv.asid_use[a];
            victim = a;
        }
    }
    cpu.flushBank(victim, false);
    cpu.priv.asid_mm[victim] = mm_id;
    cpu.priv.asid_gen[victim] = tlb_gen;
    cpu.priv.asid_use[victim] = tick;
    cpu.priv.active_asid = @intCast(victim);
    cpu.syncActivePtrs();
}

pub fn flushAsid(cpu: *Cpu, mm_id: u64, tlb_gen: u64) void {
    if (mm_id == 0) return cpu.flushBank(0, true);
    if (cpu.findAsid(mm_id)) |bank| {
        cpu.flushBank(bank, true);
        cpu.priv.asid_gen[bank] = tlb_gen;
    }
}

pub fn flushAsidRange(cpu: *Cpu, mm_id: u64, tlb_gen: u64, start: u64, end: u64) void {
    if (mm_id == 0) return cpu.flushRangeBank(0, start, end);
    if (cpu.findAsid(mm_id)) |bank| {
        if (cpu.priv.asid_gen[bank] + 1 == tlb_gen) {
            cpu.flushRangeBank(bank, start, end);
            cpu.priv.asid_gen[bank] = tlb_gen;
        } else if (cpu.priv.asid_gen[bank] < tlb_gen) {
            cpu.flushBank(bank, true);
            cpu.priv.asid_gen[bank] = tlb_gen;
        }
    }
}'''),
    ('''pub fn hostReset(cpu: *Cpu) void {
    if (jc.enabled) jc.forgetHost(cpu);
    cpu.resetCache();
}''',
     '''pub fn hostReset(cpu: *Cpu) void {
    cpu.syncActivePtrs();
    if (jc.enabled) jc.forgetHost(cpu);
    cpu.resetCache();
}'''),
])

# 3. src/a64/run.zig: export kw_set_asid, kw_flush_asid, kw_flush_asid_range
edit('src/a64/run.zig', [
    ('    @export(&kw_set_pac_keys, .{ .name = "kw_set_pac_keys" });',
     '''    @export(&kw_set_pac_keys, .{ .name = "kw_set_pac_keys" });
    @export(&kw_set_asid, .{ .name = "kw_set_asid" });
    @export(&kw_flush_asid, .{ .name = "kw_flush_asid" });
    @export(&kw_flush_asid_range, .{ .name = "kw_flush_asid_range" });'''),
    ('''fn kw_set_pac_keys(cpu: *Cpu, enabled: u32, keys: ?[*]const u64) callconv(.c) void {
    setPacKeys(cpu, enabled, keys);
}''',
     '''fn kw_set_pac_keys(cpu: *Cpu, enabled: u32, keys: ?[*]const u64) callconv(.c) void {
    setPacKeys(cpu, enabled, keys);
}
pub fn setAsid(cpu: *Cpu, pgd: u64, mm_id: u64, tlb_gen: u64) void {
    kwemu.setAsid(cpu, pgd, mm_id, tlb_gen);
}
pub fn flushAsid(cpu: *Cpu, mm_id: u64, tlb_gen: u64) void {
    kwemu.flushAsid(cpu, mm_id, tlb_gen);
}
pub fn flushAsidRange(cpu: *Cpu, mm_id: u64, tlb_gen: u64, start: u64, end: u64) void {
    kwemu.flushAsidRange(cpu, mm_id, tlb_gen, start, end);
}
fn kw_set_asid(cpu: *Cpu, pgd: u64, mm_id: u64, tlb_gen: u64) callconv(.c) void {
    kwemu.setAsid(cpu, pgd, mm_id, tlb_gen);
}
fn kw_flush_asid(cpu: *Cpu, mm_id: u64, tlb_gen: u64) callconv(.c) void {
    kwemu.flushAsid(cpu, mm_id, tlb_gen);
}
fn kw_flush_asid_range(cpu: *Cpu, mm_id: u64, tlb_gen: u64, start: u64, end: u64) callconv(.c) void {
    kwemu.flushAsidRange(cpu, mm_id, tlb_gen, start, end);
}'''),
])

# 4. src/a64/jit/common.zig: reserve l_tlb_r (8) and l_tlb_w (9)
edit('src/a64/jit/common.zig', [
    ('''pub const l_region: u32 = 8;
pub const l_nzcv: u32 = 12;
pub const l_t: u32 = 13;
pub const n_t = 8;
pub const l_alu: u32 = 21;
pub const n_alu = 8;
pub const l_br: u32 = 29;
pub const n_br = 4;
pub const l_mem: u32 = 33;
pub const n_mem = 4;
const l_xbase: u32 = 37;
const l_tpidr: u32 = 69;
pub const l_vtmp: u32 = 70;
pub const l_u: u32 = 71;''',
     '''pub const l_tlb_r: u32 = 8;
pub const l_tlb_w: u32 = 9;
pub const l_region: u32 = 10;
pub const l_nzcv: u32 = 14;
pub const l_t: u32 = 15;
pub const n_t = 8;
pub const l_alu: u32 = 23;
pub const n_alu = 8;
pub const l_br: u32 = 31;
pub const n_br = 4;
pub const l_mem: u32 = 35;
pub const n_mem = 4;
const l_xbase: u32 = 39;
const l_tpidr: u32 = 71;
pub const l_vtmp: u32 = 72;
pub const l_u: u32 = 73;'''),
])

# 5. src/a64/jit/emit.zig: export l_tlb_r / l_tlb_w and load active bank pointers in prologue
edit('src/a64/jit/emit.zig', [
    ('pub const l_region = cm.l_region;',
     'pub const l_tlb_r = cm.l_tlb_r;\npub const l_tlb_w = cm.l_tlb_w;\npub const l_region = cm.l_region;'),
    ('''pub fn prologue(e: *Emit, use: Use) void {''',
     '''pub fn prologue(e: *Emit, use: Use) void {
    e.get(jc.l_cpu);
    e.addr();
    e.mem(W.i64_load, 3, jc.active_tlb_r_off);
    e.set(cm.l_tlb_r);
    e.get(jc.l_cpu);
    e.addr();
    e.mem(W.i64_load, 3, jc.active_tlb_w_off);
    e.set(cm.l_tlb_w);'''),
])

# 6. src/emu/jitcore.zig: read active_tlb_{r,w,x} for tlbCheck, lookupFast, checkedEntry
edit('src/emu/jitcore.zig', [
    ('''pub const tlb_r_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "tlb_r");
pub const tlb_w_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "tlb_w");
/// Data-TLB index mask applied to va >> 8: (entries - 1) * 16-byte entries.
const dtlb_mask: u64 = (@typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_r")).array.len - 1) << 4;

const blocks_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "blocks");
const tlb_x_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "tlb_x");
const XTlb = @typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_x")).array.child;
/// Exec-TLB sets (2 ways each).
const xtlb_sets = @typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_x")).array.len / 2;''',
     '''pub const tlb_r_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "tlb_r");
pub const tlb_w_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "tlb_w");
pub const active_tlb_r_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "active_tlb_r");
pub const active_tlb_w_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "active_tlb_w");
pub const active_tlb_x_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "active_tlb_x");
/// Data-TLB index mask applied to va >> 8: (entries - 1) * 16-byte entries.
const dtlb_mask: u64 = (kwemu.dtlb_n - 1) << 4;

const blocks_off = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "blocks");
const XTlb = @typeInfo(@typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_x")).array.child).array.child;
/// Exec-TLB sets per ASID bank (2 ways each).
const xtlb_sets = @typeInfo(@typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_x")).array.child).array.len / 2;'''),
    # tlbCheck uses l_tlb_r / l_tlb_w with offset 0 (tag) and 8 (add)
    ('''            pub fn tlbCheck(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64) void {
                e.get(l_cpu);
                e.get(I.l_va);
                e.k64(8);
                e.op(W.i64_shr_u);
                e.k64(dtlb_mask);
                e.op(W.i64_and);
                e.op(W.i64_add);
                e.tee(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off); // tag
                e.get(I.l_va);
                if (size > 1) {
                    e.k64(size - 1);
                    e.op(W.i64_add);
                }
                e.k64(12);
                e.op(W.i64_shr_u);
                e.op(W.i64_ne);
                e.open(W.@"if", W.void_t);
                e.handBack(k, pc);
                e.close();
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off + 8); // add
                e.get(I.l_va);
                e.op(W.i64_add);
                e.addr();
            }''',
     '''            pub fn tlbCheck(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64) void {
                e.get(if (tlb_off == tlb_r_off) I.l_tlb_r else I.l_tlb_w);
                e.get(I.l_va);
                e.k64(8);
                e.op(W.i64_shr_u);
                e.k64(dtlb_mask);
                e.op(W.i64_and);
                e.op(W.i64_add);
                e.tee(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, 0); // tag
                e.get(I.l_va);
                if (size > 1) {
                    e.k64(size - 1);
                    e.op(W.i64_add);
                }
                e.k64(12);
                e.op(W.i64_shr_u);
                e.op(W.i64_ne);
                e.open(W.@"if", W.void_t);
                e.handBack(k, pc);
                e.close();
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, 8); // add
                e.get(I.l_va);
                e.op(W.i64_add);
                e.addr();
            }'''),
    # lookupFast uses active_tlb_x
    ('''            fn lookupFast(e: *Emit, lt: u32) void {
                const nsets = @typeInfo(@FieldType(@FieldType(Cpu, "priv"), "blocks")).array.len / 2;
                const gen_off = tlb_x_off + @offsetOf(XTlb, "gen");
                const bs = @sizeOf(Block);
                // l_va = cpu + exec-TLB set offset, l_e = cpu + block set offset
                e.get(l_cpu);
                e.get(I.l_npc);''',
     '''            fn lookupFast(e: *Emit, lt: u32) void {
                const nsets = @typeInfo(@FieldType(@FieldType(Cpu, "priv"), "blocks")).array.len / 2;
                const gen_off = @offsetOf(XTlb, "gen");
                const bs = @sizeOf(Block);
                // l_va = active_tlb_x + exec-TLB set offset, l_e = cpu + block set offset
                e.get(l_cpu);
                e.addr();
                e.mem(W.i64_load, 3, active_tlb_x_off);
                e.get(I.l_npc);'''),
    # checkedEntry uses active_tlb_x
    ('''            const set: u64 = tlb_x_off + 2 * ((b.pc >> 12) % xtlb_sets) * @sizeOf(XTlb) + @offsetOf(XTlb, "gen");
            e.get(l_cpu);
            e.addr();
            e.mem(W.i64_load, 3, at + @offsetOf(Block, "tgen"));
            e.tee(l_tg);
            e.get(l_cpu);
            e.addr();
            e.mem(W.i64_load, 3, set);
            e.op(W.i64_ne);
            e.get(l_tg);
            e.get(l_cpu);
            e.addr();
            e.mem(W.i64_load, 3, set + @sizeOf(XTlb));''',
     '''            const set: u64 = 2 * ((b.pc >> 12) % xtlb_sets) * @sizeOf(XTlb) + @offsetOf(XTlb, "gen");
            e.get(l_cpu);
            e.addr();
            e.mem(W.i64_load, 3, active_tlb_x_off);
            e.set(I.l_va);
            e.get(l_cpu);
            e.addr();
            e.mem(W.i64_load, 3, at + @offsetOf(Block, "tgen"));
            e.tee(l_tg);
            e.get(I.l_va);
            e.addr();
            e.mem(W.i64_load, 3, set);
            e.op(W.i64_ne);
            e.get(l_tg);
            e.get(I.l_va);
            e.addr();
            e.mem(W.i64_load, 3, set + @sizeOf(XTlb));'''),
    # comptime assert in jitcore.zig for dtlb entry size
    ('''    std.debug.assert(@sizeOf(@typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_r")).array.child) == 16);
    std.debug.assert(std.math.isPowerOfTwo(@typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_r")).array.len));
    std.debug.assert(@typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_r")).array.len ==
        @typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_w")).array.len);''',
     '''    std.debug.assert(@sizeOf(@typeInfo(@typeInfo(@FieldType(@FieldType(Cpu, "priv"), "tlb_r")).array.child).array.child) == 16);
    std.debug.assert(std.math.isPowerOfTwo(kwemu.dtlb_n));'''),
])

# 7. Append kw-v3-asid-test.zig to src/a64/jit/tests.zig
with (target / 'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n' + Path('kw-v3-asid-test.zig').read_text())
