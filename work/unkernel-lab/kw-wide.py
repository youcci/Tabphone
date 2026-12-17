# SPDX-License-Identifier: AGPL-3.0-only
"""Build a second kwemu tree from exact copies. Never modify the SDK checkout."""
import hashlib
from pathlib import Path
import shutil
import sys

source = Path.cwd()
if len(sys.argv) not in (2,3) or (len(sys.argv)==3 and sys.argv[2]!='--ring'):
    raise SystemExit('Usage: python3 kw-wide.py <new-directory> [--ring]')
target = Path(sys.argv[1]).resolve()
pins = {
    'src/emu/kwemu.zig':'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9',
    'src/emu/jitcore.zig':'983e440ee30537d4f9b445c6efabd337c83c07a38da731e7240d5242125a5cb1',
    'include/kw_emu.h':'323a6277d55135cedbbbb6e42d924e6dded49081e770d79addc26b19a58f1eff',
}
for path, digest in pins.items():
    if hashlib.sha256(Path(path).read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected unkernel source {path}')
target.mkdir()
for name in ['src', 'include', 'test', 'kernel']:
    shutil.copytree(source/name, target/name, symlinks=True)
for name in ['build.zig', 'build.zig.zon']:
    shutil.copyfile(source/name, target/name)
# Share the compiler and pinned Linux build only. Build the two versions
# sequentially, since arch/wasm/include/asm/kw_emu.h is copied by Kbuild.
(target/'vendor').symlink_to(source/'vendor', target_is_directory=True)

def edit(path, replacements):
    p = target/path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path}: {before}')
        s = s.replace(before, after)
    p.write_text(s)

if len(sys.argv)==3:
    # Keep the 285K nursery, both lookup paths, pool and replacement policy
    # identical to the baseline. Add only the 2 MiB for 128K more ring slots.
    edit('include/kw_emu.h', [('#define KW_CPU_SIZE (9 *', '#define KW_CPU_SIZE (11 *')])
    edit('src/emu/kwemu.zig', [
        ('pub const cpu_size: usize = 9 << 20;', 'pub const cpu_size: usize = 11 << 20;'),
        ('const nops = 448 * 1024', 'const nops = 576 * 1024'),
        ('16 bytes per op, 6.45 MiB', '16 bytes per op, 8.45 MiB'),
        ('pub const ten_default = 128 * 1024;', 'pub const ten_default = 256 * 1024;'),
    ])
    raise SystemExit(0)

edit('include/kw_emu.h', [('#define KW_CPU_SIZE (9 *', '#define KW_CPU_SIZE (18 *')])
edit('src/emu/kwemu.zig', [
    ('pub const cpu_size: usize = 9 << 20;', 'pub const cpu_size: usize = 18 << 20;'),
    ('const nsets = 16384;', 'const nsets = 32768;'),
    ('const nops = 448 * 1024', 'const nops = 832 * 1024'),
    ('pub const ten_default = 128 * 1024;', 'pub const ten_default = 256 * 1024;'),
    # The A64 decoder and generated inter-region branch probe must agree.
    ('((pc >> 1) ^ (pc >> 15))', '((pc >> 1) ^ (pc >> 16))'),
])
edit('src/emu/jitcore.zig', [
    ('pub const npool = 1024;', 'pub const npool = 2048;'),
    # Members use index+1 with 0 meaning empty. Index 65535 would otherwise
    # wrap to 0. Keep member_op (the operation generation) at 16 bits.
    ('members: [npool][max_members]u16,', 'members: [npool][max_members]u32,'),
    ('members: *volatile [npool][max_members]u16', 'members: *volatile [npool][max_members]u32'),
    ('const me: u16 = @intCast(blockIndex(cpu, b) + 1);', 'const me: u32 = blockIndex(cpu, b) + 1;'),
    ('e.k64(15);\n                e.op(W.i64_shr_u);\n                e.op(W.i64_xor);\n                e.k64(nsets - 1);',
     'e.k64(16);\n                e.op(W.i64_shr_u);\n                e.op(W.i64_xor);\n                e.k64(nsets - 1);'),
])
with (target/'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n'+Path(__file__).with_name('kw-wide-test.zig').read_text())
