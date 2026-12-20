# SPDX-License-Identifier: GPL-2.0-or-later
"""Two-tier JIT on top of kw-cache: compact, position-independent single-block Tier-1 modules on chaining hosts (100% cross-CPU shareable via modules.mjs), with noteHot Tier-2 multi-block region promotion and npool=4096."""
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

edit('src/emu/jitcore.zig', [
    ('pub const npool = 2048;', 'pub const npool = 4096;'),
    ('            if (limit <= 1 or selfLoop(cpu, b)) return;',
     '            // Tier-1 on chaining hosts: compile `b` alone as a compact, position-independent\n'
     '            // module shareable across all vCPUs; hot edges promote via noteHot (Tier-2).\n'
     '            if (limit <= 1 or selfLoop(cpu, b) or st.chain) return;'),
])

with (target / 'src/a64/jit/tests.zig').open('a') as f:
    f.write('\n' + Path('kw-tier1-test.zig').read_text())
