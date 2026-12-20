# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm in linux-wasm-kernel for Tabphone v5 (inherits v4 ISA/FP16 + clean SMP idle/WFI tuning)."""
from pathlib import Path
import os
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v4-linux.py'), str(ksrc), *extra], check=True)

def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# Tune default SMP spin-wait sleep backoff on contended locks so idle/blocked
# secondary vCPUs wake less aggressively and yield host CPU cores to active
# UI/Metal threads (still overridable via kw_spin_us= / kw_spin_sleep_us=).
if os.environ.get('KW_V5_SPIN_TUNE', '1') == '1':
    edit('arch/wasm/kernel/wait.c', [
        ('''static unsigned int kw_spin_us = 20;
static unsigned int kw_spin_sleep_us = 100;''',
         '''static unsigned int kw_spin_us = 12;
static unsigned int kw_spin_sleep_us = 250;'''),
    ])
