# SPDX-License-Identifier: GPL-2.0-only
"""Patch mm/shmem.c in linux-wasm-kernel for Tabphone v17:
Inherits all verified Tabphone v16..v4 kernel improvements (exact 80-import ABI parity)
and fixes the root cause of spurious global Direct-RAM PFN table wipes during Home
cross-page drags and large IOSurface turnover:

1. Metal-Scoped `tp_shmem_evict_gen` (`mm/shmem.c`):
   - Marks ONLY 256 MiB memfds created by `metal-link` (in `shmem_setattr`) by
     clearing `__GFP_MOVABLE` on their `address_space` (`tp_is_metal_shmem()`).
   - Non-Metal >= 256 MiB shmem/Mach VM/IOSurface memfds no longer trigger false
     global Metal PFN wipes when `ikernel` or iOS daemons punch holes or truncate them.
   - `metal-link`'s own synchronous `op=8` `fallocate(PUNCH_HOLE)` skips bumping
     `tp_shmem_evict_gen` because `guest-metal.mjs:zero()` synchronously clears
     those exact pages from `pfnTables.get(id)` BEFORE dispatching `op=8`, preventing
     interleaved live clients (`backboardd`/`SpringBoard`) from seeing a spurious
     global eviction mid-drag!
   - Any external punch-hole/truncate OR `shmem_writeout()` (zram swap-out) on a
     tracked Metal region still bumps `tp_shmem_evict_gen` immediately (100% sound).
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v16-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


edit('mm/shmem.c', [
    ('''extern atomic_t tp_shmem_evict_gen;

static void shmem_undo_range(struct inode *inode, loff_t lstart, uoff_t lend,
								 bool unfalloc)
{
\tif (unlikely(inode && inode->i_size >= (256UL << 20)))
\t\tatomic_inc(&tp_shmem_evict_gen);''',
     '''extern atomic_t tp_shmem_evict_gen;

static inline bool tp_is_metal_shmem(struct inode *inode)
{
\treturn inode && inode->i_size == (256UL << 20) &&
\t       !(mapping_gfp_mask(inode->i_mapping) & __GFP_MOVABLE);
}

static void shmem_undo_range(struct inode *inode, loff_t lstart, uoff_t lend,
								 bool unfalloc)
{
\tif (unlikely(tp_is_metal_shmem(inode) && strcmp(current->comm, "metal-link") != 0))
\t\tatomic_inc(&tp_shmem_evict_gen);'''),
    ('''\t\t\ti_size_write(inode, newsize);
\t\t\tif (unlikely(newsize >= (256UL << 20))) {
\t\t\t\tmapping_set_gfp_mask(inode->i_mapping,
\t\t\t\t\tmapping_gfp_mask(inode->i_mapping) & ~__GFP_MOVABLE);
\t\t\t\tmapping_set_unevictable(inode->i_mapping);
\t\t\t}''',
     '''\t\t\ti_size_write(inode, newsize);
\t\t\tif (unlikely(newsize == (256UL << 20) && !strcmp(current->comm, "metal-link"))) {
\t\t\t\tmapping_set_gfp_mask(inode->i_mapping,
\t\t\t\t\tmapping_gfp_mask(inode->i_mapping) & ~__GFP_MOVABLE);
\t\t\t\tmapping_set_unevictable(inode->i_mapping);
\t\t\t}'''),
    ('''\t/* tp_v11_writeout_guard */
\tif (unlikely(inode && inode->i_size >= (256UL << 20)))
\t\tatomic_inc(&tp_shmem_evict_gen);''',
     '''\t/* tp_v11_writeout_guard */
\tif (unlikely(tp_is_metal_shmem(inode)))
\t\tatomic_inc(&tp_shmem_evict_gen);'''),
    ('''\tif (unlikely(mapping && mapping->host &&
\t\t     mapping->host->i_size >= (256UL << 20)))
\t\treturn -EOPNOTSUPP;''',
     '''\tif (unlikely(mapping && tp_is_metal_shmem(mapping->host)))
\t\treturn -EOPNOTSUPP;'''),
])

print(f'Applied kw-v17-linux (metal-scoped tp_shmem_evict_gen + writeout guard) to {ksrc}')
