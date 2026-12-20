# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm and mm/shmem.c in linux-wasm-kernel for Tabphone v8:
1. Inherits Tabphone v7/v6 (tp_yield_us dynamic touch yield + kwvsock 1-jiffy retry
   + v5 SMP spin backoff + v4 ISA/FP16).
2. Exports `tp_shmem_evict_gen` (u32 atomic counter) incremented in mm/shmem.c
   `shmem_undo_range()` whenever a >= 256 MiB shmem/memfd region drops pages,
   providing a 2-nanosecond generation guard for zero-copy Direct Metal SAB reads.
3. Optional experimental touch-active nice>0 yield cap (KW_V8_NICE_YIELD=1, default 0:
   live ablation showed 3x extra JSPI yields on lock-holding helper daemons regressed
   Home drag changed frames from 44 to 33).
"""
from pathlib import Path
import os
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v7-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


if os.environ.get('KW_V8_LINUX', '1') == '1':
    edit('arch/wasm/Makefile', [
        ('--export=tp_yield_us',
         '--export=tp_yield_us --export=tp_shmem_evict_gen'),
    ])
    traps_edits = [
        ('''u32 tp_yield_us __aligned(4) = 20000;''',
         '''u32 tp_yield_us __aligned(4) = 20000;
atomic_t tp_shmem_evict_gen __aligned(4) = ATOMIC_INIT(1);
EXPORT_SYMBOL_GPL(tp_shmem_evict_gen);'''),
    ]
    if os.environ.get('KW_V8_NICE_YIELD', '0') == '1':
        traps_edits.append(
            ('''\tu64 yield_ns = (u64)clamp_t(u32, READ_ONCE(tp_yield_us), 2000U, 20000U) * 1000ULL;
\tbool yield = now - last_yield_ns >= yield_ns;''',
             '''\tu32 yus = clamp_t(u32, READ_ONCE(tp_yield_us), 2000U, 20000U);
\tif (unlikely(yus < 10000U && task_nice(current) > 0))
\t\tyus = 2000U;
\tu64 yield_ns = (u64)yus * 1000ULL;
\tbool yield = now - last_yield_ns >= yield_ns;''')
        )
    edit('arch/wasm/kernel/traps.c', traps_edits)
    edit('mm/shmem.c', [
        ('''static void shmem_undo_range(struct inode *inode, loff_t lstart, uoff_t lend,
								 bool unfalloc)
{''',
         '''extern atomic_t tp_shmem_evict_gen;

static void shmem_undo_range(struct inode *inode, loff_t lstart, uoff_t lend,
								 bool unfalloc)
{
\tif (unlikely(inode && inode->i_size >= (256UL << 20)))
\t\tatomic_inc(&tp_shmem_evict_gen);'''),
        ('''\t\t\ti_size_write(inode, newsize);
\t\t\tupdate_mtime = true;''',
         '''\t\t\ti_size_write(inode, newsize);
\t\t\tif (unlikely(newsize >= (256UL << 20)))
\t\t\t\tmapping_set_gfp_mask(inode->i_mapping,
\t\t\t\t\tmapping_gfp_mask(inode->i_mapping) & ~__GFP_MOVABLE);
\t\t\tupdate_mtime = true;'''),
        ('''#ifdef CONFIG_MIGRATION
\t.migrate_folio\t= migrate_folio,
#endif''',
         '''#ifdef CONFIG_MIGRATION
\t.migrate_folio\t= tp_shmem_migrate_folio,
#endif'''),
        ('''static const struct address_space_operations shmem_aops = {''',
         '''#ifdef CONFIG_MIGRATION
static int tp_shmem_migrate_folio(struct address_space *mapping,
\t\t\t\t  struct folio *dst, struct folio *src,
\t\t\t\t  enum migrate_mode mode)
{
\tif (unlikely(mapping && mapping->host &&
\t\t     mapping->host->i_size >= (256UL << 20)))
\t\treturn -EOPNOTSUPP;
\treturn migrate_folio(mapping, dst, src, mode);
}
#endif

static const struct address_space_operations shmem_aops = {'''),
    ])
