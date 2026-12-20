# SPDX-License-Identifier: GPL-2.0-only
"""Patch linux-wasm-kernel for Tabphone v11:
Inherits all verified Tabphone v10..v4 kernel improvements (including touch-active
UI wakeup preemption KW_V10_UI_WAKEUP_PREEMPT=1, with KW_V10_UI_TOUCH_QUANTUM=0)
and adds:
1. In-Guest Compressed RAM Swap (KW_V11_ZRAM=1, arch/wasm/configs/android.config):
   - Enables CONFIG_SWAP=y, CONFIG_ZSMALLOC=y, CONFIG_ZRAM=y,
     CONFIG_ZRAM_BACKEND_LZ4=y, CONFIG_ZRAM_DEF_COMP_LZ4=y so the guest can
     mount portable striped LZ4 /dev/zram0..2 swap devices (3 x 512 MiB = 1.5 GiB)
     inside Wasm memory (0 host disk I/O), preventing iOS SpringBoard jetsam
     resprings when launching multiple heavy apps in one continuous session.
2. Direct Metal Zero-Copy Swap Coherency (mm/shmem.c):
   - Marks >= 256 MiB shmem/memfd inodes (VirtualMetal Direct-RAM shared pools)
     with mapping_set_unevictable(inode->i_mapping) so kswapd never swaps live
     GPU DMA pages out to zram while normal anonymous app heaps swap freely.
   - Belt-and-suspenders: also bumps tp_shmem_evict_gen if shmem_writeout() is
     ever entered on a >= 256 MiB shmem inode.
"""
from pathlib import Path
import os
import re
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v10-linux.py'), str(ksrc), *extra], check=True)

OPT_ZRAM = os.environ.get('KW_V11_ZRAM', '1') == '1'

if OPT_ZRAM:
    cfg = ksrc / 'arch/wasm/configs/android.config'
    s = cfg.read_text()
    marker = '# Tabphone v11: in-guest LZ4 zram compressed swap\n'
    if marker not in s:
        s += (
            '\n' + marker
            + 'CONFIG_SWAP=y\n'
            + 'CONFIG_ZSMALLOC=y\n'
            + 'CONFIG_ZRAM=y\n'
            + 'CONFIG_ZRAM_BACKEND_LZ4=y\n'
            + 'CONFIG_ZRAM_DEF_COMP_LZ4=y\n'
            + 'CONFIG_ZRAM_DEF_COMP="lz4"\n'
        )
        cfg.write_text(s)

    # Pin >= 256 MiB VirtualMetal shared-memory memfd inodes unevictable so kswapd
    # never swaps GPU DMA backing pages out to zram (keeping LAB_DIRECT_RAM=1
    # zero-copy PFN mappings 100% coherent across heavy multi-app swap pressure).
    shmem_path = ksrc / 'mm/shmem.c'
    shmem = shmem_path.read_text()
    before_pin = (
        '\t\t\tif (unlikely(newsize >= (256UL << 20)))\n'
        '\t\t\t\tmapping_set_gfp_mask(inode->i_mapping,\n'
        '\t\t\t\t\tmapping_gfp_mask(inode->i_mapping) & ~__GFP_MOVABLE);\n'
    )
    after_pin = (
        '\t\t\tif (unlikely(newsize >= (256UL << 20))) {\n'
        '\t\t\t\tmapping_set_gfp_mask(inode->i_mapping,\n'
        '\t\t\t\t\tmapping_gfp_mask(inode->i_mapping) & ~__GFP_MOVABLE);\n'
        '\t\t\t\tmapping_set_unevictable(inode->i_mapping);\n'
        '\t\t\t}\n'
    )
    if after_pin not in shmem:
        if shmem.count(before_pin) != 1:
            raise ValueError(f'Expected 1 kw-v8 shmem pin site in mm/shmem.c, got {shmem.count(before_pin)}')
        shmem = shmem.replace(before_pin, after_pin)

    # Belt-and-suspenders: bump tp_shmem_evict_gen if shmem_writeout is ever invoked
    # on a >= 256 MiB shmem inode (e.g. folios faulted before ftruncate).
    wo_guard = '/* tp_v11_writeout_guard */'
    if wo_guard not in shmem:
        m = re.search(
            r'(int shmem_writeout\([^)]*\)\s*\{(?:[^{}]|\{[^{}]*\})*?struct inode \*inode = mapping->host;\n)',
            shmem,
            re.DOTALL,
        )
        if not m:
            raise ValueError('Could not locate shmem_writeout inode binding in mm/shmem.c')
        insert = (
            '\t' + wo_guard + '\n'
            '\tif (unlikely(inode && inode->i_size >= (256UL << 20)))\n'
            '\t\tatomic_inc(&tp_shmem_evict_gen);\n'
        )
        shmem = shmem[:m.end()] + insert + shmem[m.end():]
    shmem_path.write_text(shmem)

print(f'Applied kw-v11-linux (zram={OPT_ZRAM}, metal_shmem_unevictable={OPT_ZRAM}) to {ksrc}')
