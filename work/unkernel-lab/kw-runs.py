# SPDX-License-Identifier: GPL-2.0-or-later
"""Reduce central interpreter dispatch for profiled ARM64 sequences."""
from pathlib import Path
import hashlib
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/a64/opexec.zig':'c90d41d3d333c73b6a9e309abb2a90fe431ae1f9bd67174760537cfb8214d562',
    'src/a64/tier_tests.zig':'bc593327e9e67f16d8f4769b6ec3bef802bb515fb42bad973c3b1ed222d6c3b8',
}
for path, digest in pins.items():
    if hashlib.sha256(Path(path).read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected unkernel source {path}')
target.mkdir()
for name in ['src','kernel','test','include']:
    shutil.copytree(name, target/name, symlinks=True)
for name in ['build.zig','build.zig.zon']:
    shutil.copyfile(name,target/name)
(target/'vendor').symlink_to(Path.cwd()/'vendor',target_is_directory=True)

p = target/'src/a64/opexec.zig'
s = p.read_text()
a = s.index('/// Run the ops from')
s = s[:a]+'''inline fn countDispatch(comptime h: H, cpu: *Cpu) void {
    if (kwemu.stats_on) {
        cpu.priv.stats.op_hist[@intFromEnum(h)] += 1;
        const g = &cpu.priv.stats.jit.hb_gen;
        if (h != .goto) g[@intCast(g[tier.Ax.cur])] += 1;
    }
}

'''+s[a:]
a = s.index('    while (true) {',s.index('pub fn runOps('))
b = s.index('        if (r != .cont)',a)
s = s[:a]+'''    dispatch: while (true) {
        const r: Next = switch (@as(H, @enumFromInt(@as(u8, @truncate(w))))) {
            inline else => |h| blk: {
                // All these ops are non-terminators. The decoder always
                // supplies a successor, possibly a synthetic goto. Do not
                // read it until this op has completed with .cont. Keep o
                // on the exact fault, changed-code store or side exit so
                // that tier.run can refund the unexecuted suffix as usual.
                if (h == .mov or h == .ldp64 or h == .stp64) {
                    while (true) {
                        countDispatch(h, cpu);
                        const result = doOp(h, w, o, x, cpu, end_pc);
                        if (result != .cont) break :blk result;
                        o += 1;
                        w = word(o);
                        if (@as(u8, @truncate(w)) != @intFromEnum(h)) continue :dispatch;
                    }
                }
                countDispatch(h, cpu);
                const result = doOp(h, w, o, x, cpu, end_pc);
                if (h == .adds_rr or h == .adds_i or h == .movi) {
                    if (result != .cont) break :blk result;
                    const next = if (h == .movi) H.add_i else H.bcond_x;
                    o += 1;
                    w = word(o);
                    if (@as(u8, @truncate(w)) != @intFromEnum(next)) continue :dispatch;
                    countDispatch(next, cpu);
                    break :blk doOp(next, w, o, x, cpu, end_pc);
                }
                break :blk result;
            },
        };
'''+s[b:]
p.write_text(s)
with (target/'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n'+Path('kw-runs-test.zig').read_text())
