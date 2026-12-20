# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm in linux-wasm-kernel for Tabphone v4 ISA (v3 + FEAT_FPHP + FEAT_ASIMDHP) and optional 2/4/8-bank ASIDs."""
from pathlib import Path
import os
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]

# Apply v3 Linux patches first (adjusting dtlb_span for KW_ASIDS=2 -> SZ_64M).
env = os.environ.copy()
n_asids = int(env.get('KW_ASIDS', '2'))
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v3-linux.py'), str(ksrc), *extra], check=True, env=env)

def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# 1. Advertise fphp and asimdhp in AT_HWCAP & /proc/cpuinfo
edit('arch/wasm/kernel/cpu.c', [
    ('''\t{ "paca",\tHWCAP_PACA,\tKW_ISA_PACA },
\t{ "pacg",\tHWCAP_PACG,\tKW_ISA_PACG },''',
     '''\t{ "fphp",\tHWCAP_FPHP,\tKW_ISA_FPHP },
\t{ "asimdhp",\tHWCAP_ASIMDHP,\tKW_ISA_ASIMDHP },
\t{ "paca",\tHWCAP_PACA,\tKW_ISA_PACA },
\t{ "pacg",\tHWCAP_PACG,\tKW_ISA_PACG },'''),
])

# 2. If --asid with KW_ASIDS=2, keep full 64 MiB active D-TLB span!
if '--asid' in extra and n_asids == 2:
    edit('arch/wasm/kernel/process.c', [
        ('#define KW_DTLB_SPAN\tSZ_16M', '#define KW_DTLB_SPAN\tSZ_64M'),
    ])
