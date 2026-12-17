# SPDX-License-Identifier: AGPL-3.0-only
"""Unify the interpreter dispatch for simple ARM64 moves and immediate adds."""
from pathlib import Path
import hashlib
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/a64/ops.zig':'9051abd493e9efbb9d801dc682115c0f48fa00f2c800d4c8166c093540de8e0f',
    'src/a64/opexec.zig':'c90d41d3d333c73b6a9e309abb2a90fe431ae1f9bd67174760537cfb8214d562',
    'src/a64/jit/alu.zig':'f1f287cf44675f3a4c433ce1eef96e162a198eafd0055695af9e78fe1193a419',
    'src/a64/tier_tests.zig':'bc593327e9e67f16d8f4769b6ec3bef802bb515fb42bad973c3b1ed222d6c3b8',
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

def edit(path, replacements):
    p = target/path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path}: {before}')
        s = s.replace(before, after)
    p.write_text(s)

# Keep the distinctions for the optimizing compiler. The interpreter can
# share one target for all three tags. Register 32 is zero during runOps.
edit('src/a64/ops.zig', [
    ('a = b & imm (MOV register', 'a = b & (~0 >> d) (MOV register'),
    ('return mk(.movi, rd, 0, 0, 0, 0, 0, 0, v);', 'return mk(.movi, rd, zr, 0, 0, 0, 0, 0, v);'),
    ('return mk(.mov, rd, rs, 0, 0, 0, 0, 0, mask);', '''std.debug.assert(mask == dmask(true) or mask == dmask(false));
    return mk(.mov, rd, rs, 0, w32(mask == dmask(true)), 0, 0, 0, 0);'''),
])
edit('src/a64/opexec.zig', [
    ('''        .movi => {
            slot(x, w, 1).* = imm;
            return .cont;
        },
''',''),
    ('''        .mov => {
            slot(x, w, 1).* = slot(x, w, 2).* & imm;
            return .cont;
        },
        .add_i => {''','''        .movi, .mov, .add_i => {'''),
])
edit('src/a64/jit/alu.zig', [
    ('''        .mov => {
            cm.get(e, o.b);
            if (o.imm != ones) {
                e.k64(o.imm);''','''        .mov => {
            cm.get(e, o.b);
            if (o.d != 0) {
                e.k64(ones >> @intCast(o.d));'''),
])
with (target/'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n'+Path('kw-moves-test.zig').read_text())
