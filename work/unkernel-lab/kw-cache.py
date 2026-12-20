# SPDX-License-Identifier: GPL-2.0-or-later
"""Layer enlarged 22 MiB per-CPU caches (32K-set A64-aligned block table, 512K nursery + 512K tenured ring, 2048-entry sparse exec-TLB, npool=2048, gentle victim decay) on cohere."""
from pathlib import Path
import re
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-cohere.py', str(target)], check=True)

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path}: {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

edit('include/kw_emu.h', [
    ('#define KW_CPU_SIZE (9 *', '#define KW_CPU_SIZE (22 *'),
])

kw_path = target / 'src/emu/kwemu.zig'
s = kw_path.read_text()
def kw_rep(before, after):
    global s
    if s.count(before) != 1:
        raise ValueError(f'Check kwemu.zig: {before!r}')
    s = s.replace(before, after)

kw_rep('pub const cpu_size: usize = 9 << 20;', 'pub const cpu_size: usize = 22 << 20;')
kw_rep('const tlb_bits = 8;', 'const tlb_bits = 10;')
kw_rep('const nsets = 16384;', 'const nsets = 32768;')
kw_rep('const nops = 448 * 1024 - dtlb_extra_ops;', 'const nops = 1024 * 1024;')
kw_rep('pub const ten_default = 128 * 1024;', 'pub const ten_default = 512 * 1024;')
# AArch64 PCs are 4-byte aligned (pc & 3 == 0); shifting by 2 uses all 15 set
# bits within every 128 KiB window instead of leaving half the sets unused.
kw_rep('((pc >> 1) ^ (pc >> 15))', '((pc >> 2) ^ (pc >> 17))')
kw_rep('    tlb_x: [2 * tlb_n]XTlb,', '    tlb_x: [2 * tlb_n]XTlb,\n    exec_sets: [tlb_n / 64]u64,')
kw_rep('    pub fn flushAll(self: *Cpu) void {', Path('kw-xlate.inc').read_text() + '    pub fn flushAll(self: *Cpu) void {')
kw_rep('''        const x: [*]volatile XTlb = &self.priv.tlb_x;
        for (0..2 * tlb_n) |i| {
            x[i].tag = invalid_tag;
            x[i].gen = 0;
        }''', '        self.flushExec();')
kw_rep('        if (last - first >= tlb_n) return self.flushAll();',
       '        if (last - first >= 256) return self.flushAll();')
kw_rep('                const x = self.priv.tlb_x[2 * i ..][0..2];',
       '                self.priv.exec_sets[i >> 6] |= @as(u64, 1) << @intCast(i & 63);\n                const x = self.priv.tlb_x[2 * i ..][0..2];')
kw_rep('    cpu.flushAll();\n    cpu.resetCache();',
       '''    const initial: [*]volatile u64 = &cpu.priv.exec_sets;
    for (0..cpu.priv.exec_sets.len) |i| initial[i] = std.math.maxInt(u64);
    cpu.flushAll();
    cpu.resetCache();''')

def touched(m):
    indent = m[1]
    return (indent + 'var it: ExecSets = .{};\n' + indent + 'while (it.next(self)) |pair| {\n' +
            indent + '    for (pair) |*e| {\n' +
            '\n'.join('    ' + line for line in m[2].splitlines()) +
            '\n' + indent + '    }\n' + indent + '}')

s, n = re.subn(r'^( +)for \(&self\.priv\.tlb_x\) \|\*e\| \{\n(.*?)^\1\}', touched, s, flags=re.M | re.S)
if n != 5:
    raise ValueError(f'Expected 5 tlb_x loops (including retireTag), got {n}')
kw_path.write_text(s)

edit('src/emu/jitcore.zig', [
    ('pub const npool = 1024;', 'pub const npool = 2048;'),
    ('members: [npool][max_members]u16,', 'members: [npool][max_members]u32,'),
    ('members: *volatile [npool][max_members]u16', 'members: *volatile [npool][max_members]u32'),
    ('const me: u16 = @intCast(blockIndex(cpu, b) + 1);', 'const me: u32 = blockIndex(cpu, b) + 1;'),
    # Match kwemu.blockSet(pc) = (((pc >> 2) ^ (pc >> 17)) & (nsets - 1)) * 2
    ('''                e.get(I.l_npc);
                e.k64(1);
                e.op(W.i64_shr_u);
                e.get(I.l_npc);
                e.k64(15);
                e.op(W.i64_shr_u);
                e.op(W.i64_xor);
                e.k64(nsets - 1);''',
     '''                e.get(I.l_npc);
                e.k64(2);
                e.op(W.i64_shr_u);
                e.get(I.l_npc);
                e.k64(17);
                e.op(W.i64_shr_u);
                e.op(W.i64_xor);
                e.k64(nsets - 1);'''),
    # Gentle 1/16th aging instead of 50% halving on set collision, preserving
    # warm UIKit/QuartzCore countdown progress across transient cold collisions.
    ('''        kwemu.gx(cpu, kwemu.Gx.v_halved, 1);
        kwemu.gx(cpu, kwemu.Gx.v_halved_lost, (cpu.priv.jit.threshold -| s) / 2);
        keep.jx.st = s + (cpu.priv.jit.threshold -| s) / 2;''',
     '''        const loss = (cpu.priv.jit.threshold -| s) >> 4;
        kwemu.gx(cpu, kwemu.Gx.v_halved, 1);
        kwemu.gx(cpu, kwemu.Gx.v_halved_lost, loss);
        keep.jx.st = s + loss;'''),
])

with (target / 'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n' + Path('kw-cache-test.zig').read_text())
