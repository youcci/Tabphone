# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm in linux-wasm-kernel for Tabphone v3 ISA (LRCPC, JSCVT, PAuth + PR_PAC_* prctls) and optional 2 ms CPU 0 device yield."""
from pathlib import Path
import os
import sys

n_asids = int(os.environ.get('KW_ASIDS', '8'))
dtlb_span = 'SZ_32M' if n_asids == 4 else 'SZ_16M'

ksrc = Path(sys.argv[1]).resolve()
enable_devices = '--devices' in sys.argv[2:]
enable_asid = '--asid' in sys.argv[2:]

def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

# 1. arch/wasm/kernel/cpu.c: advertise jscvt, lrcpc, paca in AT_HWCAP & /proc/cpuinfo
edit('arch/wasm/kernel/cpu.c', [
    ('''\t{ "cpuid",\tHWCAP_CPUID,\t0 },\t/* only if KW_HWCAP_CPUID */
\t{ "sha3",\tHWCAP_SHA3,\tKW_ISA_SHA3 },
\t{ "sha512",\tHWCAP_SHA512,\tKW_ISA_SHA512 },''',
     '''\t{ "cpuid",\tHWCAP_CPUID,\t0 },\t/* only if KW_HWCAP_CPUID */
\t{ "jscvt",\tHWCAP_JSCVT,\tKW_ISA_JSCVT },
\t{ "lrcpc",\tHWCAP_LRCPC,\tKW_ISA_LRCPC },
\t{ "sha3",\tHWCAP_SHA3,\tKW_ISA_SHA3 },
\t{ "sha512",\tHWCAP_SHA512,\tKW_ISA_SHA512 },
\t{ "paca",\tHWCAP_PACA,\tKW_ISA_PACA },
\t{ "pacg",\tHWCAP_PACG,\tKW_ISA_PACG },'''),
])

# 2. arch/wasm/include/asm/processor.h: thread_struct PAuth state + PR_PAC_* hooks
edit('arch/wasm/include/asm/processor.h', [
    ('''\tint (*restart_fn)(void *);
\tvoid *restart_arg;
#endif
};''',
     '''\tint (*restart_fn)(void *);
\tvoid *restart_arg;
#endif
\t/* ARMv8.3-A pointer authentication (PR_PAC_* prctls). */
\tu32 pac_enabled;
\tu64 pac_gen;
\tu64 pac_keys[10];
};'''),
    ('''#define SET_TAGGED_ADDR_CTRL(arg)\tset_tagged_addr_ctrl(current, arg)
#define GET_TAGGED_ADDR_CTRL()\t\tget_tagged_addr_ctrl(current)''',
     '''#define SET_TAGGED_ADDR_CTRL(arg)\tset_tagged_addr_ctrl(current, arg)
#define GET_TAGGED_ADDR_CTRL()\t\tget_tagged_addr_ctrl(current)

/* PR_PAC_{RESET,SET_ENABLED,GET_ENABLED}_KEYS prctls */
struct kw_cpu;
long kw_pac_reset_keys(struct task_struct *task, unsigned long arg);
long kw_pac_set_enabled_keys(struct task_struct *task, unsigned long keys, unsigned long enabled);
long kw_pac_get_enabled_keys(struct task_struct *task);
void kw_sync_pac(struct kw_cpu *cpu);
#define PAC_RESET_KEYS(tsk, arg)\t\tkw_pac_reset_keys(tsk, arg)
#define PAC_SET_ENABLED_KEYS(tsk, k, e)\t\tkw_pac_set_enabled_keys(tsk, k, e)
#define PAC_GET_ENABLED_KEYS(tsk)\t\tkw_pac_get_enabled_keys(tsk)'''),
])

# 3. arch/wasm/kernel/process.c: PAuth prctl implementation, fork/exec lifecycle, fast per-CPU sync
edit('arch/wasm/kernel/process.c', [
    ('#include <linux/prctl.h>',
     '#include <linux/prctl.h>\n#include <linux/random.h>\n#include <asm/hwcap.h>'),
    ('''void flush_thread(void)
{
\t/* exec: the tagged address ABI is off again, as on arm64. */
\tclear_thread_flag(TIF_TAGGED_ADDR);
}''',
     '''static atomic64_t kw_pac_gen_seq = ATOMIC64_INIT(1);
static DEFINE_PER_CPU(u64, kw_pac_loaded_gen);
static DEFINE_PER_CPU(u32, kw_pac_loaded_en);

#define KW_PAC_ADDR_MASK (PR_PAC_APIAKEY | PR_PAC_APIBKEY | PR_PAC_APDAKEY | PR_PAC_APDBKEY)
#define KW_PAC_ALL_MASK (KW_PAC_ADDR_MASK | PR_PAC_APGAKEY)

static void kw_pac_init_thread(struct task_struct *tsk)
{
\tif (kw_elf_hwcap & (HWCAP_PACA | HWCAP_PACG))
\t\tget_random_bytes(tsk->thread.pac_keys, sizeof(tsk->thread.pac_keys));
\telse
\t\tmemset(tsk->thread.pac_keys, 0, sizeof(tsk->thread.pac_keys));
\t/* Start with address keys disabled; userspace may toggle via PR_PAC_SET_ENABLED_KEYS. */
\ttsk->thread.pac_enabled = 0;
\ttsk->thread.pac_gen = atomic64_inc_return(&kw_pac_gen_seq);
}

void kw_sync_pac(struct kw_cpu *cpu)
{
\tu32 en = current->thread.pac_enabled;
\tu64 gen = current->thread.pac_gen;
\tif (likely(this_cpu_read(kw_pac_loaded_en) == en &&
\t\t   this_cpu_read(kw_pac_loaded_gen) == gen))
\t\treturn;
\tkw_set_pac_keys(cpu, en, (kw_elf_hwcap & (HWCAP_PACA | HWCAP_PACG)) ? current->thread.pac_keys : NULL);
\tthis_cpu_write(kw_pac_loaded_en, en);
\tthis_cpu_write(kw_pac_loaded_gen, gen);
}

long kw_pac_reset_keys(struct task_struct *task, unsigned long arg)
{
\tunsigned long allowed = 0;
\tunsigned long mask;
\tif (kw_elf_hwcap & HWCAP_PACA)
\t\tallowed |= KW_PAC_ADDR_MASK;
\tif (kw_elf_hwcap & HWCAP_PACG)
\t\tallowed |= PR_PAC_APGAKEY;
\tif (!allowed)
\t\treturn -EINVAL;
\tif (arg & ~allowed)
\t\treturn -EINVAL;
\tmask = arg ? arg : allowed;
\tif (mask & PR_PAC_APIAKEY)
\t\tget_random_bytes(&task->thread.pac_keys[0], 16);
\tif (mask & PR_PAC_APIBKEY)
\t\tget_random_bytes(&task->thread.pac_keys[2], 16);
\tif (mask & PR_PAC_APDAKEY)
\t\tget_random_bytes(&task->thread.pac_keys[4], 16);
\tif (mask & PR_PAC_APDBKEY)
\t\tget_random_bytes(&task->thread.pac_keys[6], 16);
\tif (mask & PR_PAC_APGAKEY)
\t\tget_random_bytes(&task->thread.pac_keys[8], 16);
\ttask->thread.pac_gen = atomic64_inc_return(&kw_pac_gen_seq);
\treturn 0;
}

long kw_pac_set_enabled_keys(struct task_struct *task, unsigned long keys,
\t\t\t     unsigned long enabled)
{
\tif (!(kw_elf_hwcap & HWCAP_PACA))
\t\treturn -EINVAL;
\tif ((keys & ~KW_PAC_ADDR_MASK) || (enabled & ~keys))
\t\treturn -EINVAL;
\ttask->thread.pac_enabled = (task->thread.pac_enabled & ~(u32)keys) | (u32)enabled;
\ttask->thread.pac_gen = atomic64_inc_return(&kw_pac_gen_seq);
\treturn 0;
}

long kw_pac_get_enabled_keys(struct task_struct *task)
{
\tif (!(kw_elf_hwcap & HWCAP_PACA))
\t\treturn -EINVAL;
\treturn (long)(task->thread.pac_enabled & KW_PAC_ADDR_MASK);
}

void flush_thread(void)
{
\t/* exec: the tagged address ABI is off again, as on arm64. */
\tclear_thread_flag(TIF_TAGGED_ADDR);
\tkw_pac_init_thread(current);
}'''),
    ('''\t\tp->thread.fn = args->fn;
\t\tp->thread.fn_arg = args->fn_arg;
\t} else {
\t\t*childregs = *current_pt_regs();''',
     '''\t\tp->thread.fn = args->fn;
\t\tp->thread.fn_arg = args->fn_arg;
\t\tp->thread.pac_enabled = 0;
\t\tp->thread.pac_gen = 0;
\t\tmemset(p->thread.pac_keys, 0, sizeof(p->thread.pac_keys));
\t} else {
\t\t*childregs = *current_pt_regs();
\t\tp->thread.pac_enabled = current->thread.pac_enabled;
\t\tp->thread.pac_gen = current->thread.pac_gen;
\t\tmemcpy(p->thread.pac_keys, current->thread.pac_keys, sizeof(p->thread.pac_keys));'''),
])

# 4. arch/wasm/kernel/traps.c: sync active thread PAuth keys before kw_run; optional 2 ms CPU 0 yield
traps_edits = [
    ('\t\tkw_clear_reservation(cpu);',
     '\t\tkw_clear_reservation(cpu);\n\t\tkw_sync_pac(cpu);'),
]
if enable_devices:
    traps_edits.append((
        '\tbool yield = now - last_yield_ns >= KW_YIELD_NS;',
        '''\t/* CPU 0 owns the browser device queues; yield at 2 ms there so WebGPU/IO callbacks don't stall. */
\tu64 interval = IS_ENABLED(CONFIG_SMP) && !raw_smp_processor_id()
\t\t? 2 * NSEC_PER_MSEC : KW_YIELD_NS;
\tbool yield = now - last_yield_ns >= interval;'''
    ))
edit('arch/wasm/kernel/traps.c', traps_edits)

# 5. arch/wasm/kernel/kwemu_stub.c: stub kw_set_pac_keys (+ ASID stubs)
edit('arch/wasm/kernel/kwemu_stub.c', [
    ('void kw_host_reset(struct kw_cpu *cpu) { }',
     '''void kw_host_reset(struct kw_cpu *cpu) { }
void kw_set_pac_keys(struct kw_cpu *cpu, uint32_t enabled, const uint64_t keys[10]) { }'''),
])

if enable_asid:
    edit('arch/wasm/kernel/kwemu_stub.c', [
        ('void kw_set_pac_keys(struct kw_cpu *cpu, uint32_t enabled, const uint64_t keys[10]) { }',
         '''void kw_set_pac_keys(struct kw_cpu *cpu, uint32_t enabled, const uint64_t keys[10]) { }
void kw_set_asid(struct kw_cpu *cpu, uint64_t pgd, uint64_t mm_id, uint64_t tlb_gen) { cpu->pgd = pgd; }
void kw_flush_asid(struct kw_cpu *cpu, uint64_t mm_id, uint64_t tlb_gen) { }
void kw_flush_asid_range(struct kw_cpu *cpu, uint64_t mm_id, uint64_t tlb_gen, uint64_t start, uint64_t end) { }'''),
    ])
    edit('arch/wasm/kernel/process.c', [
        ('#define KW_DTLB_SPAN\tSZ_64M', f'#define KW_DTLB_SPAN\t{dtlb_span}'),
    ])
    edit('arch/wasm/include/asm/mmu.h', [
        ('''typedef struct {
\tunsigned long sigpage;\t/* user address of the rt_sigreturn trampoline */
} mm_context_t;''',
         '''#include <linux/atomic.h>

typedef struct {
\tunsigned long sigpage;\t/* user address of the rt_sigreturn trampoline */
\tu64 mm_id;\t\t/* monotonic ASID identity (0 = init_mm) */
\tatomic64_t tlb_gen;\t/* bumped before every flush of this mm */
} mm_context_t;'''),
    ])
    edit('arch/wasm/include/asm/mmu_context.h', [
        ('''void kw_mm_release(struct mm_struct *mm);

#define destroy_context destroy_context''',
         '''int kw_init_new_context(struct task_struct *tsk, struct mm_struct *mm);
#define init_new_context init_new_context
static inline int init_new_context(struct task_struct *tsk, struct mm_struct *mm)
{
\treturn kw_init_new_context(tsk, mm);
}

void kw_mm_release(struct mm_struct *mm);

#define destroy_context destroy_context'''),
    ])
    edit('arch/wasm/mm/tlb.c', [
        ('''static int __init kw_cpu_setup(void)''',
         '''static atomic64_t kw_mm_id_seq = ATOMIC64_INIT(1);

int kw_init_new_context(struct task_struct *tsk, struct mm_struct *mm)
{
\tmm->context.mm_id = atomic64_inc_return(&kw_mm_id_seq);
\tatomic64_set(&mm->context.tlb_gen, 1);
\treturn 0;
}

static int __init kw_cpu_setup(void)'''),
        ('''\tcpumask_set_cpu(smp_processor_id(), mm_cpumask(next));
\tkw_set_pgd(wasm_kw_cpu, __pa(next->pgd));
\tcpumask_clear_cpu(smp_processor_id(), mm_cpumask(kw_loaded_mm));
#else
\tkw_set_pgd(wasm_kw_cpu, __pa(next->pgd));''',
         '''\tcpumask_set_cpu(smp_processor_id(), mm_cpumask(next));
\t/* Pair with kw_flush_mm(): visible in mm_cpumask before reading tlb_gen. */
\tsmp_mb();
\tkw_set_asid(wasm_kw_cpu, __pa(next->pgd), next->context.mm_id,
\t\t    next->context.mm_id ? (u64)atomic64_read(&next->context.tlb_gen) : 0);
\tcpumask_clear_cpu(smp_processor_id(), mm_cpumask(kw_loaded_mm));
#else
\tkw_set_asid(wasm_kw_cpu, __pa(next->pgd), next->context.mm_id,
\t\t    next->context.mm_id ? (u64)atomic64_read(&next->context.tlb_gen) : 0);'''),
        ('''struct kw_flush {
\tstruct mm_struct *mm;\t/* NULL: every mm */
\tunsigned long start, end;\t/* end 0: the whole mm */
};

static void kw_flush_local(void *info)
{
\tconst struct kw_flush *f = info;

\tif (f->mm && f->mm != kw_loaded_mm)
\t\treturn;
\tif (f->end)
\t\tkw_flush_tlb_range(wasm_kw_cpu, f->start, f->end);
\telse
\t\tkw_flush_tlb_all(wasm_kw_cpu);
}''',
         '''struct kw_flush {
\tstruct mm_struct *mm;\t/* NULL: every mm */
\tu64 mm_id;
\tu64 tlb_gen;
\tunsigned long start, end;\t/* end 0: the whole mm */
};

static void kw_flush_local(void *info)
{
\tconst struct kw_flush *f = info;

\tif (!f->mm) {
\t\tkw_flush_tlb_all(wasm_kw_cpu);
\t\treturn;
\t}
\tif (f->mm_id) {
\t\tif (f->end)
\t\t\tkw_flush_asid_range(wasm_kw_cpu, f->mm_id, f->tlb_gen, f->start, f->end);
\t\telse
\t\t\tkw_flush_asid(wasm_kw_cpu, f->mm_id, f->tlb_gen);
\t\treturn;
\t}
\tif (f->mm != kw_loaded_mm)
\t\treturn;
\tif (f->end)
\t\tkw_flush_tlb_range(wasm_kw_cpu, f->start, f->end);
\telse
\t\tkw_flush_tlb_all(wasm_kw_cpu);
}'''),
        ('''static void kw_flush_mm(struct mm_struct *mm, unsigned long start,
\t\t\tunsigned long end)
{
\tstruct kw_flush f = { .mm = mm, .start = start, .end = end };

\tkw_flush_cpus(mm_cpumask(mm), &f);
}''',
         '''static void kw_flush_mm(struct mm_struct *mm, unsigned long start,
\t\t\tunsigned long end)
{
\tu64 id = mm->context.mm_id;
\tu64 gen = id ? (u64)atomic64_inc_return(&mm->context.tlb_gen) : 0;
\tstruct kw_flush f = { .mm = mm, .mm_id = id, .tlb_gen = gen, .start = start, .end = end };

\tkw_flush_cpus(mm_cpumask(mm), &f);
}'''),
        ('''\tif (mm == kw_loaded_mm) {
\t\tkw_set_pgd(wasm_kw_cpu, __pa(swapper_pg_dir));
\t\tcpumask_clear_cpu(self, mm_cpumask(mm));
\t\tkw_loaded_mm = &init_mm;
\t}''',
         '''\tif (mm->context.mm_id) {
\t\tatomic64_inc(&mm->context.tlb_gen);
\t\tmm->context.mm_id = 0;
\t}
\tif (mm == kw_loaded_mm) {
\t\tkw_set_asid(wasm_kw_cpu, __pa(swapper_pg_dir), 0, 0);
\t\tcpumask_clear_cpu(self, mm_cpumask(mm));
\t\tkw_loaded_mm = &init_mm;
\t}'''),
    ])
