# SPDX-License-Identifier: GPL-2.0-or-later
"""Build a larger ARM64 instruction TLB with sparse invalidation."""
import hashlib
from pathlib import Path
import re
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/emu/kwemu.zig':'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9',
    'src/emu/jitcore.zig':'983e440ee30537d4f9b445c6efabd337c83c07a38da731e7240d5242125a5cb1',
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
        raise ValueError(f'Check kwemu.zig near {marker}')
    s=s.replace(marker,value)

replace('const tlb_bits = 8;', 'const tlb_bits = 10;')
replace('const nops = 448 * 1024 - dtlb_extra_ops;', '''// Keep the total CPU footprint and jit/a64 offsets unchanged.
const exec_extra = (tlb_n - 256) * 2 * @sizeOf(XTlb) + tlb_n / 8;
const nops = 448 * 1024 - dtlb_extra_ops - @divExact(exec_extra, @sizeOf(Slot));''')
replace('    tlb_x: [2 * tlb_n]XTlb,', '''    tlb_x: [2 * tlb_n]XTlb,
    exec_sets: [tlb_n / 64]u64,''')
replace('    pub fn flushAll(self: *Cpu) void {',Path('kw-xlate.inc').read_text()+'    pub fn flushAll(self: *Cpu) void {')
replace('''        const x: [*]volatile XTlb = &self.priv.tlb_x;
        for (0..2 * tlb_n) |i| {
            x[i].tag = invalid_tag;
            x[i].gen = 0;
        }''','''        self.flushExec();''')
replace('        if (last - first >= tlb_n) return self.flushAll();','''        // Preserve the original range flush cutoff for both TLBs.
        if (last - first >= 256) return self.flushAll();''')
replace('                const x = self.priv.tlb_x[2 * i ..][0..2];','''                self.priv.exec_sets[i >> 6] |= @as(u64, 1) << @intCast(i & 63);
                const x = self.priv.tlb_x[2 * i ..][0..2];''')
replace('    cpu.flushAll();\n    cpu.resetCache();','''    // A zero-initialized tag could be a valid mapping of page zero.
    const initial: [*]volatile u64 = &cpu.priv.exec_sets;
    for (0..cpu.priv.exec_sets.len) |i| initial[i] = std.math.maxInt(u64);
    cpu.flushAll();
    cpu.resetCache();''')
# Keep every invalidation path, including every physical alias.
def touched(m):
    indent=m[1]
    return (indent+'var it: ExecSets = .{};\n'+indent+'while (it.next(self)) |pair| {\n'+
            indent+'    for (pair) |*e| {\n'+
            '\n'.join('    '+line for line in m[2].splitlines())+
            '\n'+indent+'    }\n'+indent+'}')
s,n=re.subn(r'^( +)for \(&self\.priv\.tlb_x\) \|\*e\| \{\n(.*?)^\1\}',touched,s,flags=re.M|re.S)
if n!=4:
    raise ValueError('Check execution TLB loops')
file.write_text(s)
with (target/'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n'+Path('kw-xlate-test.zig').read_text())
