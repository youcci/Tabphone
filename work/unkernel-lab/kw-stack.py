# SPDX-License-Identifier: GPL-2.0-or-later
"""Decode contiguous pair loads and stores for a single interpreter TLB check."""
from pathlib import Path
import hashlib
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
source = Path('src/emu/kwemu.zig')
if hashlib.sha256(source.read_bytes()).hexdigest() != 'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9':
    raise ValueError('Check fast memory helpers')
subprocess.run([sys.executable,'kw-fold.py',target],check=True)

def edit(path,anchor,code):
    p=target/path
    src=p.read_text()
    if src.count(anchor) != 1:
        raise ValueError(f'Check {path}: {anchor}')
    p.write_text(src.replace(anchor,code))

for name in ['readFast','writeFast']:
    anchor=f'pub inline fn {name}(self: *Cpu, va: u64, comptime len: u64)'
    edit(source,anchor,anchor.replace('comptime ',''))

anchor='            slot.* = .{ d.lo, d.imm };'
edit('src/a64/tier.zig',anchor,anchor+'''
            // Only non-writeback integer pair instructions. The otherwise
            // unused f byte counts prior pairs in a group. At the head, g
            // holds the length and bit 7 selects descending offsets. The
            // full decode is retained for faults, re-entry and the JIT.
            if (n != 0 and (d.h() == .ldp64 or d.h() == .stp64)) {
                const prev = &o[n - 1];
                const cur_op = &o[n];
                if (prev.h == cur_op.h and prev.b == cur_op.b and prev.f < 7 and
                    (prev.h == .stp64 or (prev.a != prev.b and prev.c != prev.b)))
                {
                    const delta = cur_op.imm -% prev.imm;
                    const reverse: u8 = if (delta == 0 -% @as(u64, 16)) 128 else 0;
                    const head = &o[n - 1 - prev.f];
                    if ((delta == 16 or reverse != 0) and (head.g & 128 == reverse or prev.f == 0)) {
                        cur_op.f = prev.f + 1;
                        head.g = reverse | (cur_op.f + 1);
                    }
                }
            }''')

anchor='/// Run the ops from'
edit('src/a64/opexec.zig',anchor,'''// Only execute a group after the current CPU has a single fast
// translation for its entire range. A miss or a page tracking code must
// have no effects. The normal per-instruction path then handles faults,
// stores into code, and budget refunds. Keep every access in guest order.
inline fn transferPairs(comptime h: H, o: [*]const Op, x: [*]u64, cpu: *Cpu, w: u64) usize {
    const tag = fld(w, 7);
    const count: usize = @intCast(tag & 127);
    const back = (tag >> 7) * (count - 1) * 16;
    const low = slot(x, w, 2).* +% o[0].imm -% back;
    const ptr = (if (h == .ldp64) cpu.readFast(low, 16 * count) else cpu.writeFast(low, 16 * count)) orelse return 0;
    var at = ptr + back;
    const stride: u64 = 16 -% ((tag >> 7) * 32);
    for (0..count) |j| {
        const pair = word(o + j);
        if (h == .ldp64) {
            const a = Cpu.hostRead(u64, at);
            const b = Cpu.hostRead(u64, at + 8);
            slot(x, pair, 1).* = a;
            slot(x, pair, 3).* = b;
        } else {
            const a = slot(x, pair, 1).*;
            const b = slot(x, pair, 3).*;
            Cpu.hostWrite(u64, at, a);
            Cpu.hostWrite(u64, at + 8, b);
        }
        at +%= stride;
    }
    return count - 1;
}

'''+anchor)
anchor='                break :blk doOp(h, w, o, x, cpu, end_pc);'
edit('src/a64/opexec.zig',anchor,'''                if (h == .ldp64 or h == .stp64) {
                    if (fld(w, 7) != 0) {
                        const more = transferPairs(h, o, x, cpu, w);
                        if (more != 0) {
                            if (kwemu.stats_on) {
                                cpu.priv.stats.op_hist[@intFromEnum(h)] += more;
                                const g = &cpu.priv.stats.jit.hb_gen;
                                g[@intCast(g[tier.Ax.cur])] += more;
                            }
                            o += more;
                            break :blk .cont;
                        }
                    }
                }
'''+anchor)
with (target/'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n'+Path('kw-stack-test.zig').read_text())
