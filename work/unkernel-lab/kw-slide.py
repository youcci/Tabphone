# SPDX-License-Identifier: GPL-2.0-or-later
"""Reclaim decoded ARM64 instructions by age in an isolated kernel build."""
import hashlib
from pathlib import Path
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/emu/kwemu.zig':'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9',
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

replace('const nops = 448 * 1024 - dtlb_extra_ops;', '''// Reserve one slot for two lap positions without changing the CPU ABI.
const nops = 448 * 1024 - dtlb_extra_ops - 1;''')
replace('    ops: [nops]Slot,','''    ops: [nops]Slot,
    old_next: u64,
    old_end: u64,''')
marker='    /// The nursery is full: discard the ops of every block decoded there.'
replace(marker,Path('kw-slide.inc').read_text()+'\n    /// Explicitly discard the ops of every block decoded in the nursery.')
marker='        self.priv.ops_used = 0;'
assert s.count(marker)==2
s=s.replace(marker,marker+'''
        self.priv.old_next = 0;
        self.priv.old_end = 0;''')
replace('        if (self.priv.ops_used + D.max_slots > self.priv.nursery) self.resetNursery();',
        '        const record = self.reserveDecode(D.max_slots);')
marker='        D.decode(self, b, pc, host);'
replace(marker,marker+'''
        self.priv.ops[record].lo = set + way;
        self.priv.ops[record].hi = self.priv.ops_used;''')
file.write_text(s)
with (target/'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n'+Path('kw-slide-test.zig').read_text())
