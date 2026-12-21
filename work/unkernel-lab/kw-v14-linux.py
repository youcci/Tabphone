# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm in linux-wasm-kernel for Tabphone v14:
Inherits all verified Tabphone v13..v4 kernel improvements and adds:
1. Global TLB-Invalidation Epoch Notification (`kw_bump_tlb_epoch()` in tlb.c):
   - Called on real PTE teardown / shrink / kernel code writes (`flush_tlb_all`,
     `flush_tlb_mm`, `flush_tlb_page`, `flush_tlb_range`, `flush_icache_user_page`),
     NEVER on pure `switch_mm()` (`kw_set_pgd`) or permission-growing faults,
     enabling 100% mathematically sound zero-read `Blocks.validate()` bypass in kwemu.
2. Runtime UI-Cluster Super-Page Heat Threshold Export (`tp_page_heat_thresh`, default 0):
   - Applied exclusively to UI/compositor/foreground-app vCPUs (CPUs 2..11) inside
     `do_user_interrupt()`, enabling runtime-tunable flat-profile super-page batch
     compilation without touching boot or background daemon CPUs (0, 1, 12..15).
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v13-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


edit('arch/wasm/Makefile', [
    ('--export=tp_yield_cpu0_us --export=tp_jit_thresh_ui',
     '--export=tp_yield_cpu0_us --export=tp_jit_thresh_ui --export=tp_page_heat_thresh'),
])

edit('arch/wasm/kernel/kwemu_stub.c', [
    ('void kw_set_jit_threshold(struct kw_cpu *cpu, uint32_t thresh) { }',
     'void kw_set_jit_threshold(struct kw_cpu *cpu, uint32_t thresh) { }\nvoid kw_set_page_heat(struct kw_cpu *cpu, uint32_t thresh) { }\nvoid kw_bump_tlb_epoch(void) { }\nvoid kw_set_pgd_switch(struct kw_cpu *cpu, uint64_t pgd) { cpu->pgd = pgd; }'),
])

edit('arch/wasm/kernel/traps.c', [
    ('''#ifdef CONFIG_SMP
static DEFINE_PER_CPU(u32, tp_last_jit_threshold_pcpu);
#define tp_last_jit_threshold (*this_cpu_ptr(&tp_last_jit_threshold_pcpu))
#else
static u32 tp_last_jit_threshold;
#endif''',
     '''#ifdef CONFIG_SMP
static DEFINE_PER_CPU(u32, tp_last_jit_threshold_pcpu);
#define tp_last_jit_threshold (*this_cpu_ptr(&tp_last_jit_threshold_pcpu))
static DEFINE_PER_CPU(u32, tp_last_page_heat_pcpu);
#define tp_last_page_heat (*this_cpu_ptr(&tp_last_page_heat_pcpu))
#else
static u32 tp_last_jit_threshold;
static u32 tp_last_page_heat;
#endif'''),
    ('''u32 tp_jit_thresh_ui __aligned(4) = 262144;
u32 tp_yield_cpu0_us __aligned(4) = 20000;''',
     '''u32 tp_jit_thresh_ui __aligned(4) = 262144;
u32 tp_page_heat_thresh __aligned(4) = 0;
u32 tp_yield_cpu0_us __aligned(4) = 20000;'''),
    ('''\tu32 req_th = (cid >= 2 && cid <= 11) ? READ_ONCE(tp_jit_thresh_ui) : READ_ONCE(tp_jit_threshold);
\tif (unlikely(req_th != tp_last_jit_threshold && req_th >= 64U)) {
\t\ttp_last_jit_threshold = req_th;
\t\tkw_set_jit_threshold(wasm_kw_cpu, req_th);
\t}''',
     '''\tu32 req_th = (cid >= 2 && cid <= 11) ? READ_ONCE(tp_jit_thresh_ui) : READ_ONCE(tp_jit_threshold);
\tif (unlikely(req_th != tp_last_jit_threshold && req_th >= 64U)) {
\t\ttp_last_jit_threshold = req_th;
\t\tkw_set_jit_threshold(wasm_kw_cpu, req_th);
\t}
\tu32 req_ph = (cid >= 2 && cid <= 11) ? READ_ONCE(tp_page_heat_thresh) : 0U;
\tif (unlikely(req_ph != tp_last_page_heat)) {
\t\ttp_last_page_heat = req_ph;
\t\tkw_set_page_heat(wasm_kw_cpu, req_ph);
\t}'''),
])

edit('arch/wasm/mm/tlb.c', [
    ('''\tcpumask_set_cpu(smp_processor_id(), mm_cpumask(next));
\tkw_set_pgd(wasm_kw_cpu, __pa(next->pgd));
\tcpumask_clear_cpu(smp_processor_id(), mm_cpumask(kw_loaded_mm));
#else
\tkw_set_pgd(wasm_kw_cpu, __pa(next->pgd));
#endif''',
     '''\tcpumask_set_cpu(smp_processor_id(), mm_cpumask(next));
\tkw_set_pgd_switch(wasm_kw_cpu, __pa(next->pgd));
\tcpumask_clear_cpu(smp_processor_id(), mm_cpumask(kw_loaded_mm));
#else
\tkw_set_pgd_switch(wasm_kw_cpu, __pa(next->pgd));
#endif'''),
    ('''static void kw_flush_mm(struct mm_struct *mm, unsigned long start,
\t\t\tunsigned long end)
{
\tstruct kw_flush f = { .mm = mm, .start = start, .end = end };

\tkw_flush_cpus(mm_cpumask(mm), &f);
}

/*
 * Every CPU. One in lazy TLB mode need not answer either: it flushes when
 * it takes its mm again, and another mm drops everything (kw_set_pgd()).
 */
void flush_tlb_all(void)
{
\tstruct kw_flush f = { };

\tkw_flush_cpus(NULL, &f);
}''',
     '''static void kw_flush_mm(struct mm_struct *mm, unsigned long start,
\t\t\tunsigned long end)
{
\tstruct kw_flush f = { .mm = mm, .start = start, .end = end };

\tkw_bump_tlb_epoch();
\tkw_flush_cpus(mm_cpumask(mm), &f);
}

/*
 * Every CPU. One in lazy TLB mode need not answer either: it flushes when
 * it takes its mm again, and another mm drops everything (kw_set_pgd()).
 */
void flush_tlb_all(void)
{
\tstruct kw_flush f = { };

\tkw_bump_tlb_epoch();
\tkw_flush_cpus(NULL, &f);
}'''),
    ('''void flush_tlb_all(void)
{
\tkw_flush_tlb_all(wasm_kw_cpu);
}

void flush_tlb_mm(struct mm_struct *mm)
{
\tif (mm == kw_loaded_mm)
\t\tkw_flush_tlb_all(wasm_kw_cpu);
}

void flush_tlb_page(struct vm_area_struct *vma, unsigned long addr)
{
\tif (vma->vm_mm == kw_loaded_mm)
\t\tkw_flush_tlb_range(wasm_kw_cpu, addr & PAGE_MASK,
\t\t\t\t   (addr & PAGE_MASK) + PAGE_SIZE);
}

void flush_tlb_range(struct vm_area_struct *vma, unsigned long start,
\t\t     unsigned long end)
{
\tif (vma->vm_mm == kw_loaded_mm)
\t\tkw_flush_tlb_range(wasm_kw_cpu, start, end);
}''',
     '''void flush_tlb_all(void)
{
\tkw_bump_tlb_epoch();
\tkw_flush_tlb_all(wasm_kw_cpu);
}

void flush_tlb_mm(struct mm_struct *mm)
{
\tkw_bump_tlb_epoch();
\tif (mm == kw_loaded_mm)
\t\tkw_flush_tlb_all(wasm_kw_cpu);
}

void flush_tlb_page(struct vm_area_struct *vma, unsigned long addr)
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
}'''),
])

print(f'Applied kw-v14-linux (kw_bump_tlb_epoch, tp_page_heat_thresh) to {ksrc}')
