# SPDX-License-Identifier: GPL-2.0-or-later
"""Keep the code epoch check and narrow cross-CPU instruction invalidation."""
import hashlib
from pathlib import Path
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/emu/kwemu.zig':'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9',
    'src/a64/tier.zig':'454dc9f40f9e395f6c72e67b28e1614010f1067fa51b204a702749020ede3c98',
    'src/a64/jit/tests.zig':'1147bbd7ec7618cf1459882b2322c2234df63f70c4ea70419d5d5f24943fa53e',
}
for path, digest in pins.items():
    if hashlib.sha256(Path(path).read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected unkernel source {path}')
target.mkdir()
for name in ['src', 'include', 'test', 'kernel']:
    shutil.copytree(name, target/name, symlinks=True)
for name in ['build.zig', 'build.zig.zon']:
    shutil.copyfile(name, target/name)
(target/'vendor').symlink_to(Path.cwd()/'vendor', target_is_directory=True)
file = target/'src/emu/kwemu.zig'
s = file.read_text()
def replace(marker, value):
    global s
    if s.count(marker)!=1:
        raise ValueError(f'Check {file} near {marker}')
    s=s.replace(marker,value)

replace('    pub const end = mark_drops + 1;', '''    pub const remote_checks = mark_drops + 1;
    pub const remote_overflow = remote_checks + 1;
    pub const remote_missing = remote_checks + 2;
    pub const remote_tags = remote_checks + 3;
    pub const remote_marked = remote_checks + 4;
    pub const remote_unknown = remote_checks + 5;
    pub const end = remote_unknown + 1;''')
replace('    pub fn icInvalidate(self: *Cpu, addr: u64) void {',
        '    pub fn icInvalidate(self: *Cpu, addr: u64) ?u64 {')
replace('''        if (self.hostPageOf(va)) |page| {
            if (self.isMarked(page)) {''','''        const physical = self.hostPageOf(va);
        if (physical) |page| {
            if (self.isMarked(page)) {''')
replace('''        self.priv.smc = 1;
    }

    /// Host address of the page mapped''','''        self.priv.smc = 1;
        return physical;
    }

    // Every executable block with a live translation is marked. As in
    // icInvalidate, retire all mappings of the physical page. Include
    // every marked page with the same tag on wider linear memories.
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

    /// Host address of the page mapped''')
file.write_text(s)
file=target/'src/a64/tier.zig'
s=file.read_text()
replace('var code_epoch: extern struct { v: u64 align(128) = 0, pad: [120]u8 = @splat(0) } = .{};',Path('kw-broadcast.inc').read_text().rstrip())
replace('''// every block end, where it also polls *irq_pending; on a change it retires
// all its exec-TLB generations (each block is revalidated against memory''','''// every block end, where it also polls *irq_pending; on a change it retires
// affected exec-TLB generations, or all if uncertain (revalidated against memory''')
replace('/// Retire everything if another CPU invalidated code since this one last','/// Retire affected code if another CPU invalidated code since this one last')
replace('''    cpu.priv.a64.seen_epoch = e;
    cpu.retireAll();''','''    const seen = cpu.priv.a64.seen_epoch;
    cpu.priv.a64.seen_epoch = e;
    retireChanges(cpu, seen, e);''')
replace('''pub fn icIvau(cpu: *Cpu, va: u64) void {
    if (multi_cpu) {''','''pub fn icIvau(cpu: *Cpu, va: u64) void {
    const page = cpu.icInvalidate(va);
    if (multi_cpu) {''')
replace('        const old = @atomicRmw(u64, &code_epoch.v, .Add, 1, .seq_cst);', '''        const e = reserveChange();
        const old = e -% 1;
        if (page == null) kwemu.gx(cpu, kwemu.Gx.remote_unknown, 1);''')
replace('        // This CPU is current if it was before: it invalidates here.', '''        publishChange(e, page);
        // This CPU is current if it was before: it invalidated locally.''')
replace('    cpu.icInvalidate(va);\n}', '}')
file.write_text(s)
with (target/'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n'+Path('kw-broadcast-test.zig').read_text())
