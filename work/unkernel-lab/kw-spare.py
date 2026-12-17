# SPDX-License-Identifier: GPL-2.0-or-later
"""Use a small overflow area when both primary entries are compiled."""
from pathlib import Path
import subprocess
import sys

target=Path(sys.argv[1]).resolve()
subprocess.run([sys.executable,'kw-remap.py',target],check=True)
core=target/'src/emu/kwemu.zig'
src=core.read_text()

def patch(old,new):
    global src
    if src.count(old)!=1:
        raise ValueError(f'Check kwemu.zig at {old}')
    src=src.replace(old,new)

patch('const nsets = 16384;', 'pub const nsets = 16384;')
patch('const nblocks = 2 * nsets;', '''// Only the two original ways participate in lookupIn and generated
// inter-module dispatch. A miss can still enter the spill block via run.
const spare = if (jc.enabled) 2048 else 0;
const nblocks = 2 * nsets + spare;
comptime {
    std.debug.assert(nblocks < std.math.maxInt(u16));
    std.debug.assert(spare * @sizeOf(Block) % @sizeOf(Slot) == 0);
}
pub fn spillIndex(pc: u64) usize {
    return 2 * nsets + @as(usize, @intCast(((pc >> 2) ^ (pc >> 13) ^ (pc >> 24) ^ (pc >> 35)) & 2047));
}''')
patch('const nops = 448 * 1024 - dtlb_extra_ops;',
      'const nops = 448 * 1024 - dtlb_extra_ops - spare * @sizeOf(Block) / @sizeOf(Slot);')
patch('''        const v = &self.priv.victim[set / 2];
        // Reuse a way that already holds this pc (stale copy), else the victim.
        const way: usize = if (self.priv.blocks[set].pc == pc) 0 else if (self.priv.blocks[set + 1].pc == pc) 1 else blk: {
            const w = if (jc.enabled) jc.victim(self, self.priv.blocks[set..][0..2], v.*) else v.*;
            v.* ^= 1;
            break :blk w;
        };
        const b = &self.priv.blocks[set + way];''', '''        const v = &self.priv.victim[set / 2];
        const primary = self.priv.blocks[set..][0..2];
        // Reuse an existing entry even when stale. Never create two
        // live copies at the same pc, or move an installed member.
        const b = if (primary[0].pc == pc) &primary[0] else if (primary[1].pc == pc) &primary[1] else blk: {
            if (jc.enabled) {
                const extra = &self.priv.blocks[spillIndex(pc)];
                if (extra.pc == pc) break :blk extra;
                if (primary[0].jx.st >= jc.compiled and primary[1].jx.st >= jc.compiled and extra.jx.st < jc.compiled)
                    break :blk extra;
            }
            const w = if (jc.enabled) jc.victim(self, primary, v.*) else v.*;
            v.* ^= 1;
            break :blk &primary[w];
        };''')
patch('''        count(self, "decoded", 1);
        const v = &self.priv.victim[set / 2];''','''        // The slow lookup has already resolved execute permission and
        // the current generation. Read an overflow slot only after a
        // miss in both primary ways, including a stale primary PC.
        if (jc.enabled and self.priv.blocks[set].pc != pc and self.priv.blocks[set + 1].pc != pc) {
            const extra = &self.priv.blocks[spillIndex(pc)];
            if (extra.pc == pc and extra.op != op_gone) {
                if (extra.tgen == gen) return extra;
                if (D.validate(self, extra, host)) {
                    extra.host = host;
                    extra.tgen = gen;
                    self.markCode(host & ~page_mask, extra.mask);
                    count(self, "revalidated", 1);
                    return extra;
                }
            }
        }
        count(self, "decoded", 1);
        const v = &self.priv.victim[set / 2];''')
core.write_text(src)
# The generated inter-module lookup uses the same primary mask as blockSet.
# Overflow entries do not add sets and are probed only by the slow path.
core=target/'src/emu/jitcore.zig'
src=core.read_text()
patch('const nsets = @typeInfo(@FieldType(@FieldType(Cpu, "priv"), "blocks")).array.len / 2;',
      'const nsets = kwemu.nsets;')
core.write_text(src)
with (target/'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n'+Path('kw-spare-test.zig').read_text())

