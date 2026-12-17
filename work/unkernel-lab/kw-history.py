# SPDX-License-Identifier: GPL-2.0-or-later
"""Keep countdown progress for recently displaced uncompiled blocks."""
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

replace('const nops = 448 * 1024 - dtlb_extra_ops;', '''// Budget 96 KiB of the nursery per CPU for eviction history. The size of
// the CPU, tenured ring and all offsets used in generated code stay fixed.
const History = extern struct { pc: u64, host: u64, remaining: u32 };
const histories = if (jc.enabled) 4096 else 0;
const history_slots = histories * @sizeOf(History) / @sizeOf(Slot);
const nops = 448 * 1024 - dtlb_extra_ops - history_slots;''')
replace('    ops: [nops]Slot,','''    ops: [nops]Slot,
    history: [histories]History,''')
marker='    /// Drop every decoded block and all compiled code (kw_cpu_init,'
replace(marker,'''    // A different hash from blockSet. Only the JIT countdown is saved.
    // Key by both virtual and translated address. Consume once and let
    // normal decode with current bytes, permissions and generation proceed.
    fn prior(self: *Cpu, pc: u64) *History {
        return &self.priv.history[@as(usize, @intCast(((pc >> 2) ^ (pc >> 14) ^ (pc >> 26)) & (histories - 1)))];
    }

    pub fn rememberHeat(self: *Cpu, pc: u64, host: u64, remaining: u32) void {
        const threshold = self.priv.jit.threshold;
        if (remaining == jc.never or remaining >= jc.compiled or remaining >= threshold) return;
        // Don't displace an entry for a cold, infrequently seen block.
        if (threshold - remaining < 512) return;
        self.prior(pc).* = .{ .pc = pc, .host = host, .remaining = remaining };
    }

    pub fn recallHeat(self: *Cpu, pc: u64, host: u64) u32 {
        const record = self.prior(pc);
        if (record.pc != pc or record.host != host) return jc.never;
        record.pc = std.math.maxInt(u64);
        const remaining = record.remaining;
        if (remaining >= self.priv.jit.threshold) return jc.never;
        return remaining;
    }

'''+marker)
marker='''        if (stats_on) for (&self.priv.blocks) |*b| a64_tier.axLost(self, b, true);
        if (jc.enabled) jc.releaseAll(self);'''
replace(marker,marker+'''
        if (jc.enabled) {
            const h: [*]volatile History = &self.priv.history;
            for (0..histories) |i| h[i].pc = std.math.maxInt(u64);
        }''')
marker='        const heat: u32 = if (jc.enabled and b.pc == pc and b.host == host and b.jx.st < jc.compiled) b.jx.st else jc.never;'
replace(marker,'''        var heat: u32 = jc.never;
        if (jc.enabled) {
            if (b.pc == pc and b.host == host) {
                if (b.jx.st < jc.compiled) heat = b.jx.st;
            } else {
                heat = self.recallHeat(pc, host);
                if (b.pc != std.math.maxInt(u64)) self.rememberHeat(b.pc, b.host, b.jx.st);
            }
        }''')
file.write_text(s.replace('return @ptrCast(&self.priv.ops);\n    }\n\n};',
                          'return @ptrCast(&self.priv.ops);\n    }\n};'))
with (target/'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n'+Path('kw-history-test.zig').read_text())
