# SPDX-License-Identifier: GPL-2.0-or-later
"""Use prior compilations in the same VM to guide ARM64 tiering."""
import hashlib
from pathlib import Path
import shutil
import sys

root = Path(__file__).resolve().parent
target = Path(sys.argv[1]).resolve()
for file, digest in {
    'src/emu/kwemu.zig':'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9',
    'src/emu/jitcore.zig':'983e440ee30537d4f9b445c6efabd337c83c07a38da731e7240d5242125a5cb1',
    'src/a64/jit/tests.zig':'1147bbd7ec7618cf1459882b2322c2234df63f70c4ea70419d5d5f24943fa53e',
}.items():
    if hashlib.sha256(Path(file).read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected unkernel source {file}')
target.mkdir()
for name in ['src', 'include', 'test', 'kernel']:
    shutil.copytree(name, target/name, symlinks=True)
for name in ['build.zig', 'build.zig.zon']:
    shutil.copyfile(name, target/name)
(target/'vendor').symlink_to(Path.cwd()/'vendor', target_is_directory=True)

def patch(file,old,new):
    p=target/file
    src=p.read_text()
    if src.count(old)!=1:
        raise ValueError(f'Review {file} at {old}')
    p.write_text(src.replace(old,new))

marker='/// Initial JIT state of a newly decoded block.'
core='src/emu/jitcore.zig'
patch(core,marker,(root/'kw-heat.inc').read_text()+'\n'+marker)
marker='            costShift(st, r);'
patch(core,marker,marker+'''
            // Only a successful compilation of the hot head is evidence.
            // Region growth and incidental members do not refresh it.
            if (hot and st.threshold >= 65536) noteCompiled(b.pc, b.host);''')
marker='        if (jc.enabled and heat != jc.never) b.jx.st = heat;'
patch('src/emu/kwemu.zig',marker,'''        if (jc.enabled) {
            const left = if (heat != jc.never) heat else b.jx.st;
            b.jx.st = jc.priorBudget(pc, host, b.jx.st, left);
        }''')
with (target/'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n'+(root/'kw-heat-test.zig').read_text())
