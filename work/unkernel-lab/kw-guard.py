# SPDX-License-Identifier: GPL-2.0-or-later
"""Use overflow for blocks that would otherwise lose substantial JIT progress."""
from pathlib import Path
import subprocess
import sys

target=Path(sys.argv[1]).resolve()
subprocess.run([sys.executable,'kw-spare.py',target],check=True)

def patch(name,old,new):
    p=target/'src/emu'/name
    src=p.read_text()
    if src.count(old)!=1:
        raise ValueError(f'Check {name} at {old}')
    p.write_text(src.replace(old,new))

marker='fn heatOf(cpu: *Cpu, b: *const Block) u32 {'
patch('jitcore.zig',marker,'''// Prefer overflow when the two residents have already done significant
// work, even before compilation. Do not trade away a hotter overflow block.
// Charge a small amount on actual replacement to age out unused residents.
pub fn spillInstead(cpu: *Cpu, ways: *[2]Block, extra: *Block) bool {
    if (extra.jx.st >= compiled) return false;
    const least = @min(heatOf(cpu, &ways[0]), heatOf(cpu, &ways[1]));
    if (least == std.math.maxInt(u32)) return true;
    const limit = cpu.priv.jit.threshold;
    if (least < @max(2048, limit >> 7) or heatOf(cpu, extra) >= least) return false;
    for (ways) |*resident| {
        const s = resident.jx.st;
        if (s != never and s < compiled) resident.jx.st = s + ((limit -| s) >> 5);
    }
    return true;
}

'''+marker)
patch('kwemu.zig',
      'primary[0].jx.st >= jc.compiled and primary[1].jx.st >= jc.compiled and extra.jx.st < jc.compiled',
      'jc.spillInstead(self, primary, extra)')
with (target/'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n'+Path('kw-guard-test.zig').read_text())
