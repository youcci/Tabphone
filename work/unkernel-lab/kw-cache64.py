# SPDX-License-Identifier: GPL-2.0-or-later
"""Layer larger JIT pool (4096), 60 KiB module emit buffer (eliminates shortened re-emits), and 1024-entry DTLB flush log on kw-cache."""
from pathlib import Path
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-cache.py', str(target)], check=True)

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path}: {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

edit('src/emu/kwemu.zig', [
    ('const dlog_len = 256;', 'const dlog_len = 1024;'),
])

edit('src/emu/jitcore.zig', [
    ('pub const npool = 2048;', 'pub const npool = 4096;'),
    ('pub const buf_size = 32 * 1024;', 'pub const buf_size = 60 * 1024;'),
])
