# SPDX-License-Identifier: GPL-2.0-only
"""Linux kernel patch for Tabphone v27 (runs kw-v26-linux.py first, with the
same arguments): the kernel side of kw-v27-policy.py.

1. kw_poll_jit_installs() once after each yield to the host
   (tp_yield_to_host()). The host can put a module that it compiled
   asynchronously into the table only while this CPU's JavaScript event loop
   runs, so kw_run() has nothing to poll. (The idle runs that loop, too, but
   the first slice after it ends with a yield soon enough: a poll there as
   well does not get code used any sooner.) The engine relies on polls from
   the first one on, and grows regions as v26 before.
2. Runtime parameters, for the UI CPUs (2..11) once the host has booted
   (tp_yield_cpu0_us <= 4000), in /sys/module/kernel/parameters and on the
   command line:
     kw_shared_fast  instructions after which a block that another CPU has
                     compiled compiles here too. 0: never. Default: what
                     tp_page_heat_thresh (LAB_PAGE_HEAT_THRESH) says, as in
                     v26, and that word alone turns page heat on.
     kw_admit        kw_set_admit(), 65536. An engine built without
                     KW_V27_SELECTIVE_ADMIT ignores it.
3. Leave and call user_mode_loop() again. V8 replaces a function's code only
   for new calls, and a task calls user_mode_loop() once: after an Instant Boot
   every task runs in the baseline code it was resumed with, for good. Each new
   value of the parameter kw_reenter lets every task return the next time it
   leaves the kernel, where its whole state is in pt_regs, and call the loop
   again, which is now the optimized one. Nothing is interrupted for it. The
   host rings bit 16 of a CPU's doorbell (see kw-v26-linux.py), once
   user_mode_loop has tiered up:

     Atomics.or(ready, cpu, 16);  // any one CPU, for all of them
     const word = Atomics.load(ready, 16 + cpu) >>> 2;
     if (word) { Atomics.or(ram, word, 1 << 27); Atomics.notify(ram, word); }

   Without a ring nothing changes. /proc/kwpark (a snapshot in place) also
   makes every task call the loop again, but it ends their sleeps: an
   epoll_wait(), sigtimedwait() or timed recv() returns -EINTR, and it gives
   up with -EBUSY if a task does not park within 2 s.

Needs an engine with kw-v27-policy.py (with any flags). No import or export
changes: both new engine calls are resolved inside vmlinux.
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v26-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


edit('arch/wasm/include/asm/irq.h', [
    ('''#define tp_host_urgent()	(READ_ONCE(tp_jit_ready[raw_smp_processor_id()]) > 1U)
''',
     '''#define tp_host_urgent()	(READ_ONCE(tp_jit_ready[raw_smp_processor_id()]) > 1U)
/* A bit of the bell: every task leaves user_mode_loop() and calls it again. */
#define TP_BELL_REENTER		16U
'''),
])

edit('arch/wasm/include/asm/entry.h', [
    ('''void __noreturn user_mode_loop(struct pt_regs *regs);
''',
     '''void user_mode_loop(struct pt_regs *regs);
void __noreturn kw_user_mode(struct pt_regs *regs);
'''),
])

edit('arch/wasm/kernel/traps.c', [
    ('''#include <linux/kw_park.h>
''',
     '''#include <linux/kw_park.h>
#include <linux/moduleparam.h>
'''),
    ('''u32 tp_jit_ready[32] __aligned(4);
#ifdef CONFIG_SMP
''',
     '''u32 tp_jit_ready[32] __aligned(4);

/* UINT_MAX: as tp_page_heat_thresh says. 0: off. */
static unsigned int kw_shared_fast = UINT_MAX;
core_param(kw_shared_fast, kw_shared_fast, uint, 0644);
/* kw_set_admit(). 0: off. */
static unsigned int kw_admit = 65536;
core_param(kw_admit, kw_admit, uint, 0644);
/* Each new value makes every task call user_mode_loop() again. */
static unsigned int kw_reenter;
core_param(kw_reenter, kw_reenter, uint, 0644);

#ifdef CONFIG_SMP
static DEFINE_PER_CPU(u32, tp_last_admit_pcpu);
#define tp_last_admit (*this_cpu_ptr(&tp_last_admit_pcpu))
'''),
    ('''static u32 tp_last_shared_fast;
#endif
''',
     '''static u32 tp_last_shared_fast;
static u32 tp_last_admit;
#endif
'''),
    ('''	xchg(&tp_jit_ready[cid], 0);
	kw_yield_to_host();
	last_yield_ns = wasm_cpu_clock_get_monotonic();
}
''',
     '''	/* Through a volatile pointer: inlined, it would end up in user_mode_loop(). */
	void (*volatile poll)(struct kw_cpu *) = kw_poll_jit_installs;
	u32 bell = xchg(&tp_jit_ready[cid], 0);

	kw_yield_to_host();
	last_yield_ns = wasm_cpu_clock_get_monotonic();
	/* The host may have installed what it compiled in the background. */
	poll(wasm_kw_cpu);
	if (unlikely(bell & TP_BELL_REENTER))
		WRITE_ONCE(kw_reenter, READ_ONCE(kw_reenter) + 1);
}
'''),
    ('''	u32 sf_val = (raw_ph >= 2U && raw_ph < 4096U) ? (raw_ph << 6) : (raw_ph >= 4096U ? 32768U : 0U);
	u32 req_sf = (cid >= 2 && cid <= 11 && sf_val != 0U && READ_ONCE(tp_yield_cpu0_us) <= 4000U) ? sf_val : 0U;
''',
     '''	bool ui = cid >= 2 && cid <= 11 && READ_ONCE(tp_yield_cpu0_us) <= 4000U;
	u32 sf_val = READ_ONCE(kw_shared_fast);
	if (sf_val == UINT_MAX)
		sf_val = (raw_ph >= 2U && raw_ph < 4096U) ? (raw_ph << 6) : (raw_ph >= 4096U ? 32768U : 0U);
	u32 req_sf = ui ? sf_val : 0U;
'''),
    ('''		kw_set_shared_fast(wasm_kw_cpu, req_sf);
	}
''',
     '''		kw_set_shared_fast(wasm_kw_cpu, req_sf);
	}
	u32 req_admit = ui ? READ_ONCE(kw_admit) : 0U;
	if (unlikely(req_admit != tp_last_admit)) {
		tp_last_admit = req_admit;
		kw_set_admit(wasm_kw_cpu, req_admit);
	}
'''),
    ('''void __noreturn user_mode_loop(struct pt_regs *regs)
{
	struct kw_cpu *cpu = wasm_kw_cpu;
	unsigned int ev;
''',
     '''/*
 * User mode, for good. The host's compiler replaces the code of a function
 * for new calls only, so the loop returns here when kw_reenter changes.
 * Through a volatile pointer, or the loop would be inlined: by LLVM, by
 * wasm-opt (its only call) or by the host.
 */
void __noreturn kw_user_mode(struct pt_regs *regs)
{
	void (*volatile loop)(struct pt_regs *) = user_mode_loop;

	for (;;)
		loop(regs);
}

void user_mode_loop(struct pt_regs *regs)
{
	struct kw_cpu *cpu = wasm_kw_cpu;
	unsigned int reenter = READ_ONCE(kw_reenter);
	unsigned int ev;
'''),
    ('''		if (kw_park_users_pending())
			kw_park_user();
''',
     '''		if (kw_park_users_pending())
			kw_park_user();
		/* Or go on in a new call (kw_user_mode). */
		if (unlikely(READ_ONCE(kw_reenter) != reenter))
			return;
'''),
])

for rel, calls in (('arch/wasm/kernel/process.c', 2), ('arch/wasm/kernel/park.c', 1)):
    p = ksrc / rel
    s = p.read_text()
    if s.count('	user_mode_loop(regs);\n') != calls:
        raise ValueError(f'Check the calls of user_mode_loop() in {rel}')
    p.write_text(s.replace('	user_mode_loop(regs);\n', '	kw_user_mode(regs);\n'))

edit('arch/wasm/kernel/kwemu_stub.c', [
    ('''void kw_set_shared_fast(struct kw_cpu *cpu, uint32_t thresh) { }
''',
     '''void kw_set_shared_fast(struct kw_cpu *cpu, uint32_t thresh) { }
void kw_poll_jit_installs(struct kw_cpu *cpu) { }
void kw_set_admit(struct kw_cpu *cpu, uint32_t insns) { }
'''),
])

print(f'Applied kw-v27-linux (polls after yields, kw_shared_fast, kw_admit, kw_reenter) to {ksrc}')
