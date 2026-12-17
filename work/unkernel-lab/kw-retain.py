# SPDX-License-Identifier: AGPL-3.0-only
"""Retain more evidence of repeated execution on ARM64 cache collisions."""
from pathlib import Path
import hashlib
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/emu/jitcore.zig':'983e440ee30537d4f9b445c6efabd337c83c07a38da731e7240d5242125a5cb1',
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
file = target/'src/emu/jitcore.zig'
s = file.read_text()
old = '''        kwemu.gx(cpu, kwemu.Gx.v_halved, 1);
        kwemu.gx(cpu, kwemu.Gx.v_halved_lost, (cpu.priv.jit.threshold -| s) / 2);
        keep.jx.st = s + (cpu.priv.jit.threshold -| s) / 2;'''
assert s.count(old)==1
file.write_text(s.replace('loses half its progress', 'loses an eighth of its progress')
    .replace(old, '''        // Round up so an inactive survivor eventually becomes cold.
        // A lower current threshold must never create countdown progress.
        const progress = cpu.priv.jit.threshold -| s;
        const loss = (progress >> 3) + @as(u32, @intFromBool(progress & 7 != 0));
        kwemu.gx(cpu, kwemu.Gx.v_halved, 1);
        kwemu.gx(cpu, kwemu.Gx.v_halved_lost, loss);
        keep.jx.st = s + loss;'''))
with (target/'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n'+Path('kw-retain-test.zig').read_text())
