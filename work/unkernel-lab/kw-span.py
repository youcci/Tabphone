# SPDX-License-Identifier: GPL-2.0-or-later
"""Fuse address translation for contiguous generated ARM64 memory accesses."""
from pathlib import Path
import hashlib
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/a64/jit/mem.zig':'ec08ee21b40b9d064438ce963d21f656b44d2990ad7f5d065ebca0a5813c947f',
    'src/a64/jit/tests.zig':'1147bbd7ec7618cf1459882b2322c2234df63f70c4ea70419d5d5f24943fa53e',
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

p = target/'src/a64/jit/mem.zig'
s = p.read_text()
s = s.replace('pub const Ext = struct {};','''pub const Ext = struct {
    end: usize = 0,
    low: u64 = 0,
};''')
a = s.index('pub fn emit(e: *Emit')
s = s[:a]+Path('kw-span.inc').read_text()+'\n'+s[a:]
s = s.replace('pub fn emit(e: *Emit, o: Op, at: At) void {','''pub fn emit(e: *Emit, o: Op, at: At) void {
    if (emitSpan(e, o, at)) return;''')
s = s.replace('    _ = .{ e, o };','''    _ = o;
    e.x.mem = .{};''')
p.write_text(s)
with (target/'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n'+Path('kw-span-test.zig').read_text())
