# SPDX-License-Identifier: AGPL-3.0-only
"""Compare the saved instruction words directly in straight-line ARM64 blocks."""
from pathlib import Path
import hashlib
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/emu/kwemu.zig':'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9',
    'src/a64/tier.zig':'454dc9f40f9e395f6c72e67b28e1614010f1067fa51b204a702749020ede3c98',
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

# Up to 64 ops and one trailing goto fit in a byte. Preserve ninsn at its
# original offset and width, as used in generated WebAssembly branches.
edit('src/emu/kwemu.zig', [('    n: u16,\n    /// Guest instructions.', '''    n: u8,
    /// All raw words are contiguous from host, with no followed B/BL.
    linear: u8 = 0,
    /// Guest instructions.''')])
edit('src/a64/tier.zig', [
    ('pub const max_block = 64;', '''pub const max_block = 64;
comptime {
    std.debug.assert(max_block + 1 <= std.math.maxInt(u8));
    std.debug.assert(@offsetOf(Block, "ninsn") == 38);
}'''),
    ('        var pc = b.pc;\n        for (o, 0..) |op, k| {', '''        if (b.linear != 0) {
            // Sized unaligned reads. Neither source can be read beyond the
            // last decoded instruction, even at the last word of a page.
            const saved: [*]align(4) const u64 = @ptrCast(raw);
            const count: usize = b.ninsn;
            var i: usize = 0;
            while (i + 4 <= count) : (i += 4) {
                const addr = b.host + i * 4;
                if (Cpu.hostRead(u64, addr) != saved[i / 2] or
                    Cpu.hostRead(u64, addr + 8) != saved[i / 2 + 1]) return false;
            }
            if (i + 2 <= count) {
                if (Cpu.hostRead(u64, b.host + i * 4) != saved[i / 2]) return false;
                i += 2;
            }
            return i == count or Cpu.hostRead(u32, b.host + i * 4) == raw[i];
        }
        var pc = b.pc;
        for (o, 0..) |op, k| {'''),
    ('        var mask: u64 = 0;\n        while (n < max_block)', '''        var mask: u64 = 0;
        var linear: u8 = 1;
        while (n < max_block)'''),
    ('                        cur = t;\n                        end = false;', '''                        linear = 0;
                        cur = t;
                        end = false;'''),
    ('            .ninsn = @intCast(ninsn),', '''            .linear = linear,
            .ninsn = @intCast(ninsn),'''),
])
with (target/'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n'+Path(__file__).with_name('kw-linear-test.zig').read_text())
