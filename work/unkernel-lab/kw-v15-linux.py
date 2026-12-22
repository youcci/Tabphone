# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm and mm/mprotect.c in linux-wasm-kernel for Tabphone v15:
Inherits all verified Tabphone v14..v4 kernel improvements and adds:
1. VM_EXEC-Scoped Global TLB-Epoch Notification (`arch/wasm/mm/tlb.c` + `mm/mprotect.c`):
   - In v14, `kw_flush_mm()` bumped `kw_bump_tlb_epoch()` unconditionally on EVERY
     non-exec data/heap/IOSurface `munmap` or `madvise(MADV_DONTNEED)`, wiping
     `val_epoch` across all 16 CPUs and triggering unnecessary `Blocks.validate()`
     memory re-reads.
   - In v15, `flush_tlb_page(vma, ...)` and `flush_tlb_range(vma, ...)` ONLY bump
     `kw_bump_tlb_epoch()` when `!vma || (vma->vm_flags & VM_EXEC)`, while
     `flush_tlb_all()`, `flush_tlb_mm()`, `flush_icache_user_page()`, and
     `mm/mprotect.c` (`VM_EXEC` removal) bump unconditionally (100% sound).
2. Runtime Background-vCPU Yield Export (`tp_yield_bg_us`, default 20000):
   - Applied exclusively to background daemon CPUs (`cid == 1 || cid >= 12`) inside
     `do_user_interrupt()` so host runtime can optionally ablate gentle background
     throttling during active touch gestures without touching UI CPUs `2..11` or CPU 0.
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v14-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


edit('arch/wasm/Makefile', [
    ('--export=tp_yield_cpu0_us --export=tp_jit_thresh_ui --export=tp_page_heat_thresh',
     '--export=tp_yield_cpu0_us --export=tp_yield_bg_us --export=tp_jit_thresh_ui --export=tp_page_heat_thresh'),
])

edit('arch/wasm/kernel/traps.c', [
    ('''u32 tp_page_heat_thresh __aligned(4) = 0;
u32 tp_yield_cpu0_us __aligned(4) = 20000;''',
     '''u32 tp_page_heat_thresh __aligned(4) = 0;
u32 tp_yield_cpu0_us __aligned(4) = 20000;
u32 tp_yield_bg_us __aligned(4) = 20000;'''),
    ('''\tu32 raw_yield_us = (cid == 0) ? READ_ONCE(tp_yield_cpu0_us) : READ_ONCE(tp_yield_us);''',
     '''\tu32 raw_yield_us = (cid == 0) ? READ_ONCE(tp_yield_cpu0_us)
\t\t: ((cid == 1 || cid >= 12) ? READ_ONCE(tp_yield_bg_us) : READ_ONCE(tp_yield_us));'''),
])

# Scope kw_bump_tlb_epoch() in arch/wasm/mm/tlb.c to VM_EXEC VMAs (plus flush_tlb_all / flush_tlb_mm)
edit('arch/wasm/mm/tlb.c', [
    ('''static void kw_flush_mm(struct mm_struct *mm, unsigned long start,
\t\t\tunsigned long end)
{
\tstruct kw_flush f = { .mm = mm, .start = start, .end = end };

\tkw_bump_tlb_epoch();
\tkw_flush_cpus(mm_cpumask(mm), &f);
}''',
     '''static void kw_flush_mm(struct mm_struct *mm, unsigned long start,
\t\t\tunsigned long end)
{
\tstruct kw_flush f = { .mm = mm, .start = start, .end = end };

\tkw_flush_cpus(mm_cpumask(mm), &f);
}'''),
    ('''void flush_tlb_mm(struct mm_struct *mm)
{
\tkw_flush_mm(mm, 0, 0);
}

void flush_tlb_page(struct vm_area_struct *vma, unsigned long addr)
{
\tkw_flush_mm(vma->vm_mm, addr & PAGE_MASK, (addr & PAGE_MASK) + PAGE_SIZE);
}

void flush_tlb_range(struct vm_area_struct *vma, unsigned long start,
\t\t     unsigned long end)
{
\tkw_flush_mm(vma->vm_mm, start, end);
}''',
     '''void flush_tlb_mm(struct mm_struct *mm)
{
\tkw_bump_tlb_epoch();
\tkw_flush_mm(mm, 0, 0);
}

void flush_tlb_page(struct vm_area_struct *vma, unsigned long addr)
{
\tif (!vma || (vma->vm_flags & VM_EXEC))
\t\tkw_bump_tlb_epoch();
\tkw_flush_mm(vma->vm_mm, addr & PAGE_MASK, (addr & PAGE_MASK) + PAGE_SIZE);
}

void flush_tlb_range(struct vm_area_struct *vma, unsigned long start,
\t\t     unsigned long end)
{
\tif (!vma || (vma->vm_flags & VM_EXEC))
\t\tkw_bump_tlb_epoch();
\tkw_flush_mm(vma->vm_mm, start, end);
}'''),
    ('''void flush_tlb_page(struct vm_area_struct *vma, unsigned long addr)
{
\tkw_bump_tlb_epoch();
\tif (vma->vm_mm == kw_loaded_mm)
\t\tkw_flush_tlb_range(wasm_kw_cpu, addr & PAGE_MASK,
\t\t\t\t   (addr & PAGE_MASK) + PAGE_SIZE);
}

void flush_tlb_range(struct vm_area_struct *vma, unsigned long start,
\t\t     unsigned long end)
{
\tkw_bump_tlb_epoch();
\tif (vma->vm_mm == kw_loaded_mm)
\t\tkw_flush_tlb_range(wasm_kw_cpu, start, end);
}''',
     '''void flush_tlb_page(struct vm_area_struct *vma, unsigned long addr)
{
\tif (!vma || (vma->vm_flags & VM_EXEC))
\t\tkw_bump_tlb_epoch();
\tif (vma->vm_mm == kw_loaded_mm)
\t\tkw_flush_tlb_range(wasm_kw_cpu, addr & PAGE_MASK,
\t\t\t\t   (addr & PAGE_MASK) + PAGE_SIZE);
}

void flush_tlb_range(struct vm_area_struct *vma, unsigned long start,
\t\t     unsigned long end)
{
\tif (!vma || (vma->vm_flags & VM_EXEC))
\t\tkw_bump_tlb_epoch();
\tif (vma->vm_mm == kw_loaded_mm)
\t\tkw_flush_tlb_range(wasm_kw_cpu, start, end);
}'''),
])

# Belt-and-suspenders soundness for mprotect removing VM_EXEC: vma_flags_reset_once()
# clears VMA_EXEC_BIT before change_protection() -> flush_tlb_range(), so bump
# kw_bump_tlb_epoch() whenever old_vma_flags had VMA_EXEC_BIT and new_vma_flags drops it.
edit('mm/mprotect.c', [
    ('\tchange_protection(tlb, vma, start, end, mm_cp_flags);\n',
     '\tchange_protection(tlb, vma, start, end, mm_cp_flags);\n'
     '#ifdef CONFIG_WASM\n'
     '\tif (vma_flags_test(&old_vma_flags, VMA_EXEC_BIT) &&\n'
     '\t    !vma_flags_test(&new_vma_flags, VMA_EXEC_BIT)) {\n'
     '\t\textern void kw_bump_tlb_epoch(void);\n'
     '\t\tkw_bump_tlb_epoch();\n'
     '\t}\n'
     '#endif\n'),
])

print(f'Applied kw-v15-linux (vm_exec_tlb_epoch, tp_yield_bg_us) to {ksrc}')
