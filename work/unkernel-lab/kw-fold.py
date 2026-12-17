# SPDX-License-Identifier: GPL-2.0-or-later
"""Mark common ARM64 pairs at decode, preserving block layout for the JIT."""
from pathlib import Path
import hashlib
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/a64/tier.zig':'454dc9f40f9e395f6c72e67b28e1614010f1067fa51b204a702749020ede3c98',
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

def insert_before(path, anchor, code):
    p = target/path
    src = p.read_text()
    if src.count(anchor) != 1:
        raise ValueError(f'Unexpected patch site in {path}')
    p.write_text(src.replace(anchor,code+anchor))

insert_before('src/a64/tier.zig', '            // Two 8-byte stores', '''            // Bit 7 of g is unused on these three op kinds. The JIT can
            // still consume either slot independently, including blocks
            // entered at the second instruction. Never tag across blocks.
            if (n != 0 and (d.h() == .bcond_x or d.h() == .add_i)) {
                const prev = &o[n - 1];
                if (d.h() == .bcond_x) {
                    if ((prev.h == .adds_rr and prev.g & 3 == 1) or
                        (prev.h == .adds_i and prev.e == 1 and prev.f == 0))
                        prev.g |= 128;
                } else if (prev.h == .movi and d.op().d == 0 and
                    d.op().a == prev.a and d.op().b == prev.a)
                {
                    prev.g |= 128;
                }
            }
''')
insert_before('src/a64/opexec.zig', '                break :blk doOp(h, w, o, x, cpu, end_pc);', '''                if (h == .adds_rr or h == .adds_i or h == .movi) {
                    if (w >> 63 != 0) {
                        if (kwemu.stats_on) {
                            const next = if (h == .movi) H.add_i else H.bcond_x;
                            cpu.priv.stats.op_hist[@intFromEnum(next)] += 1;
                            const g = &cpu.priv.stats.jit.hb_gen;
                            g[@intCast(g[tier.Ax.cur])] += 1;
                        }
                        if (h == .movi) {
                            // X-width MOV/ADR(P) and in-place ADD/SUB.
                            slot(x, w, 1).* = o[0].imm +% o[1].imm;
                            o += 1;
                            break :blk .cont;
                        }
                        // CMP and a side exit. Keep W operands in the high
                        // half to compute all four flags at either width.
                        const cw: u6 = if (h == .adds_rr) @intCast((fld(w, 7) & 8) << 2) else sh(w, 4);
                        const lhs = slot(x, w, 2).* << cw;
                        const rhs = if (h == .adds_rr) slot(x, w, 3).* << cw else ~o[0].imm;
                        const diff = lhs -% rhs;
                        const zero: u64 = @intFromBool(diff == 0);
                        const carry: u64 = @intFromBool(lhs >= rhs);
                        const ov = ((lhs ^ rhs) & (lhs ^ diff)) >> 63;
                        const flags = ((diff >> 63) << 3) | (zero << 2) | (carry << 1) | ov;
                        nzcvPtr(x).* = @intCast(flags << 28);
                        o += 1; // refund relative to the branch, not CMP
                        if (((word(o) >> 32) >> @intCast(flags)) & 1 == 0) break :blk .cont;
                        x[ops.zr] = o[0].imm;
                        break :blk .side;
                    }
                }
''')
with (target/'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n'+Path('kw-fold-test.zig').read_text())
