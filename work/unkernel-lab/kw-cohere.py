# SPDX-License-Identifier: GPL-2.0-or-later
"""Layer exact cross-CPU instruction coherence (global decoded-page filter + 2048-entry journal) on fold."""
import hashlib
from pathlib import Path
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/emu/kwemu.zig': 'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9',
    'src/a64/tier.zig': '454dc9f40f9e395f6c72e67b28e1614010f1067fa51b204a702749020ede3c98',
    'src/a64/jit/tests.zig': '1147bbd7ec7618cf1459882b2322c2234df63f70c4ea70419d5d5f24943fa53e',
}
for path, digest in pins.items():
    if hashlib.sha256(Path(path).read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected unkernel source {path}')

subprocess.run([sys.executable, 'kw-fold.py', str(target)], check=True)

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path}: {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

edit('src/emu/kwemu.zig', [
    ('    pub const end = mark_drops + 1;', '''    pub const remote_checks = mark_drops + 1;
    pub const remote_overflow = remote_checks + 1;
    pub const remote_missing = remote_checks + 2;
    pub const remote_tags = remote_checks + 3;
    pub const remote_marked = remote_checks + 4;
    pub const remote_unknown = remote_checks + 5;
    pub const remote_filtered = remote_checks + 6;
    pub const end = remote_filtered + 1;'''),
    ('pub const nmarks = 4096;', '''pub const nmarks = 4096;
/// Global 1-bit-per-4KiB-page filter of physical pages ever decoded by any CPU
/// (128 KiB covers all 1,048,576 4 KiB pages of 32-bit linear memory exactly).
/// Monotonic 0 -> 1: never hides an invalidation, eliminates cross-CPU epoch
/// bumps when IC IVAU targets freshly mapped / unexecuted pages.
var global_code_pages: [32768]u32 = @splat(0);'''),
    ('    pub fn icInvalidate(self: *Cpu, addr: u64) void {',
     '    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {'),
    ('''        if (self.hostPageOf(va)) |page| {
            if (self.isMarked(page)) {''', '''        const physical = self.hostPageOf(va);
        if (physical) |page| {
            if (self.isMarked(page)) {'''),
    ('''        self.priv.smc = 1;
    }

    /// Host address of the page mapped''', '''        self.priv.smc = 1;
        return physical;
    }

    pub inline fn noteGlobalCodePage(host_page: u64) void {
        const idx: usize = @intCast((host_page >> page_shift) & 0xfffff);
        const bit: u32 = @as(u32, 1) << @intCast(idx & 31);
        const slot = &global_code_pages[idx >> 5];
        if (@atomicLoad(u32, slot, .monotonic) & bit == 0) {
            _ = @atomicRmw(u32, slot, .Or, bit, .seq_cst);
        }
    }

    /// True if any CPU has ever decoded code from `host_page`. Executes a
    /// local seq_cst RMW on this CPU's private padding word so prior guest
    /// stores to `host_page` are ordered before reading `global_code_pages`.
    pub fn hasGlobalCodePage(self: *Cpu, host_page: u64) bool {
        _ = @atomicRmw(u32, &self.priv.a64._stop_pad, .Add, 0, .seq_cst);
        const idx: usize = @intCast((host_page >> page_shift) & 0xfffff);
        const bit: u32 = @as(u32, 1) << @intCast(idx & 31);
        return (@atomicLoad(u32, &global_code_pages[idx >> 5], .acquire) & bit) != 0;
    }

    pub fn retireTag(self: *Cpu, tag: u64) void {
        comptime std.debug.assert(nmarks / mark_ways <= 1 << 20);
        gx(self, Gx.remote_tags, 1);
        for (self.markSet(tag)) |*m| {
            if (m.mask == 0 or m.key & 0xfffff000 != tag) continue;
            const page = m.key & ~page_mask;
            gx(self, Gx.remote_marked, 1);
            for (&self.priv.tlb_x) |*e| {
                if (e.gen != 0 and e.tag != invalid_tag and (e.tag << page_shift) +% e.add == page) e.gen = self.newGen();
            }
        }
    }

    /// Host address of the page mapped'''),
    ('''        const host = try self.execHost(pc);
        const gen = self.execGen(pc);''', '''        const host = try self.execHost(pc);
        const gen = self.execGen(pc);
        noteGlobalCodePage(host & ~page_mask);'''),
])

edit('src/a64/tier.zig', [
    ('var code_epoch: extern struct { v: u64 align(128) = 0, pad: [120]u8 = @splat(0) } = .{};',
     Path('kw-cohere.inc').read_text().rstrip()),
    ('''    cpu.priv.a64.seen_epoch = e;
    cpu.retireAll();''', '''    const seen = cpu.priv.a64.seen_epoch;
    cpu.priv.a64.seen_epoch = e;
    retireChanges(cpu, seen, e);'''),
    ('''pub fn icIvau(cpu: *Cpu, va: u64) void {
    if (multi_cpu) {
        const old = @atomicRmw(u64, &code_epoch.v, .Add, 1, .seq_cst);
        // This CPU is current if it was before: it invalidates here.
        if (old == cpu.priv.a64.seen_epoch) cpu.priv.a64.seen_epoch = old +% 1;
    }
    cpu.icInvalidate(va);
}''', '''pub fn icIvau(cpu: *Cpu, va: u64) void {
    const page = cpu.icInvalidate(va);
    if (multi_cpu) {
        if (page) |p| {
            if (!cpu.hasGlobalCodePage(p)) {
                kwemu.gx(cpu, kwemu.Gx.remote_filtered, 1);
                return;
            }
        } else {
            kwemu.gx(cpu, kwemu.Gx.remote_unknown, 1);
        }
        const e = reserveChange();
        const old = e -% 1;
        publishChange(e, page);
        // This CPU is current if it was before: it invalidated locally.
        if (old == cpu.priv.a64.seen_epoch) cpu.priv.a64.seen_epoch = e;
    }
}'''),
])

with (target / 'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n' + Path('kw-cohere-test.zig').read_text())
