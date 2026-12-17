# SPDX-License-Identifier: GPL-2.0-or-later
"""Use spare region slots to compile frequently visited same-page code."""
from pathlib import Path
import hashlib
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
core = Path('src/emu/jitcore.zig')
tests = Path('src/a64/jit/tests.zig')
for path,digest in {
    core:'983e440ee30537d4f9b445c6efabd337c83c07a38da731e7240d5242125a5cb1',
    tests:'1147bbd7ec7618cf1459882b2322c2234df63f70c4ea70419d5d5f24943fa53e',
}.items():
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected unkernel source {path}')
subprocess.run([sys.executable,'kw-fold.py',target],check=True)
s=(target/core).read_text()

def edit(anchor,after):
    global s
    if s.count(anchor)!=1:
        raise ValueError(f'Check JIT patch site {anchor}')
    s=s.replace(anchor,after)

anchor='        /// Collect the region for b (see above).'
edit(anchor,'''        // A short list for otherwise unused slots, collected during the
        // existing walk. Only candidate() can supply entries, so the same
        // translation, backing page, opcode and self-loop checks apply.
        const Neighbors = struct {
            const Entry = struct { idx: u32, heat: u32 };
            entries: [4]Entry = undefined,
            len: usize = 0,

            fn offer(list: *Neighbors, idx: u32, heat: u32) void {
                var j: usize = 0;
                while (j < list.len and list.entries[j].heat >= heat) j += 1;
                if (j == list.entries.len) return;
                list.len = @min(list.len + 1, list.entries.len);
                var k = list.len - 1;
                while (k > j) : (k -= 1) list.entries[k] = list.entries[k - 1];
                list.entries[j] = .{ .idx = idx, .heat = heat };
            }

            fn fill(list: *const Neighbors, rg: *Region, limit: usize) void {
                var left: u32 = 64;
                for (list.entries[0..list.len]) |entry| {
                    if (rg.n >= limit) return;
                    const count = rg.cpu.priv.blocks[entry.idx].ninsn;
                    if (count > left) continue;
                    const before = rg.n;
                    addMember(rg, entry.idx);
                    if (rg.n != before) left -= count;
                }
            }
        };

'''+anchor)
edit('            pageWarm(cpu, b, rg, limit);','''            var extra: Neighbors = .{};
            pageWarm(cpu, b, rg, limit, &extra);''')
anchor='''            }
        }

        /// Add the blocks of b's page'''
edit(anchor,'''            }
            // All ordinary members have priority, including branch targets
            // on other pages. Extra members do not start a recursive walk.
            extra.fill(rg, limit);
        }

        /// Add the blocks of b's page''')
edit('fn pageWarm(cpu: *Cpu, b: *const Block, rg: *Region, limit: usize) void {',
     'fn pageWarm(cpu: *Cpu, b: *const Block, rg: *Region, limit: usize, extra: *Neighbors) void {')
edit('                if (heatOf(cpu, &cpu.priv.blocks[i]) >= min) addMember(rg, i);',
'''                const heat = heatOf(cpu, &cpu.priv.blocks[i]);
                if (heat >= min) {
                    addMember(rg, i);
                } else if (cpu.priv.jit.threshold >= 65536 and heat >= (min >> 4) and cpu.priv.blocks[i].ninsn <= 32) {
                    extra.offer(i, heat);
                }''')
(target/core).write_text(s)
with (target/tests).open('a') as f:
    f.write('\n'+Path('kw-near-test.zig').read_text())
