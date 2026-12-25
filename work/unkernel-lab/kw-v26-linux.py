# SPDX-License-Identifier: GPL-2.0-only
"""Linux kernel patch for Tabphone v26 (on v25): the JIT-ready flag becomes a
per-CPU host doorbell that cannot be lost, and that ends a slice early.

A vCPU's JavaScript event loop runs only while the CPU yields: a secondary CPU
sleeps in memory.atomic.wait32, so not even idle time delivers its messages.

1. Lost wakes. v13..v25 cleared tp_jit_ready[cpu] before the interrupts and the
   reschedule, and yielded after them. A task that lost the CPU in between
   yielded late, and one that moved to another CPU (kw_user_resume) never did:
   the flag was gone and the module stayed in the inbox until the next 20 ms
   yield. The plain read-then-clear could also erase a flag set in between.
   Now the swap (xchg) is the last thing before the yield, on the same CPU.
2. Event-driven yield. The value the host stores picks the boundary, so one
   kernel serves both arms of an A/B run:
     1   at the next slice end (what v13..v25 hosts store)
     >1  before this CPU runs more user code, or sleeps (LAB_EVENT_YIELD=1)
   The normal budget (tp_yield_*_us) is unchanged while no bell rings. The cost
   then is one load per entry to user mode and per idle: no clock read, no
   JSPI. Interrupts and IPIs are still taken before the yield.

No import or export changes. Slots 16..31 of tp_jit_ready, unused with 16 CPUs,
publish the address of each CPU's pending-interrupt word, so that the host can
also end a running block or a sleep. Host side, after posting the message:

  // ready: Int32Array of 32 at tp_jit_ready; ram: Int32Array of all memory.
  // Bits: 2 JIT module, 4 Metal reply, 8 touch (the kernel tests only > 1).
  Atomics.or(ready, cpu, bit);
  const word = Atomics.load(ready, 16 + cpu) >>> 2;  // 0 before v26
  if (word) { Atomics.or(ram, word, 1 << 27); Atomics.notify(ram, word); }

Bit 27 is KW_IPI_KICK, which has no handler. JIT modules go to the CPU that
asked for them. Metal replies and touch go to CPU 0: its worker alone owns
those queues, so a yield of a UI CPU could not deliver them.
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v25-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


edit('arch/wasm/include/asm/irq.h', [
    ('''/* Nanoseconds until the next timer expiry, -1 if none. */
long long wasm_timer_timeout(void);
''',
     '''/* Nanoseconds until the next timer expiry, -1 if none. */
long long wasm_timer_timeout(void);

/*
 * Host doorbells: [cpu] is not 0 while a message waits in that CPU's host,
 * whose event loop runs only when the CPU yields. 1: yield at the next slice
 * end; more: before it runs more user code or sleeps. [16 + cpu] holds the
 * address of the CPU's pending word, for a kick from the host.
 */
extern u32 tp_jit_ready[32];
#define tp_host_urgent()	(READ_ONCE(tp_jit_ready[raw_smp_processor_id()]) > 1U)
'''),
])

edit('arch/wasm/kernel/traps.c', [
    ('''static void do_user_interrupt(struct pt_regs *regs)
{''',
     '''/*
 * Swap the doorbell here, last before the host runs: a bell that rings
 * meanwhile is in this swap or still set. Any earlier, the task could lose
 * this CPU for good in the exit work, with the bell cleared but unanswered.
 */
static void tp_yield_to_host(int cid)
{
	xchg(&tp_jit_ready[cid], 0);
	kw_yield_to_host();
	last_yield_ns = wasm_cpu_clock_get_monotonic();
}

static void do_user_interrupt(struct pt_regs *regs)
{'''),
    ('''	bool yield = now - last_yield_ns >= yield_ns;
	if (unlikely((unsigned int)cid < 32U && READ_ONCE(tp_jit_ready[cid]))) {
		WRITE_ONCE(tp_jit_ready[cid], 0);
		yield = true;
	}
''',
     '''	bool yield = now - last_yield_ns >= yield_ns;
'''),
    ('''	if (yield && !IS_ENABLED(CONFIG_SMP)) {
		kw_yield_to_host();
		last_yield_ns = wasm_cpu_clock_get_monotonic();
	}
''',
     '''	if (!IS_ENABLED(CONFIG_SMP) && (yield || READ_ONCE(tp_jit_ready[cid])))
		tp_yield_to_host(cid);
'''),
    ('''	if (yield && IS_ENABLED(CONFIG_SMP)) {
		kw_yield_to_host();
		last_yield_ns = wasm_cpu_clock_get_monotonic();
	}
}
''',
     '''	if (IS_ENABLED(CONFIG_SMP) && (yield || READ_ONCE(tp_jit_ready[cid])))
		tp_yield_to_host(cid);
}
'''),
    ('''		kw_clear_reservation(cpu);
		kw_sync_pac(cpu);
''',
     '''		kw_clear_reservation(cpu);
		kw_sync_pac(cpu);

		/* Nothing runs on a budget of 0: do_user_interrupt() yields first. */
		if (unlikely(tp_host_urgent()))
			cpu->budget = 0;
'''),
])

edit('arch/wasm/kernel/irq.c', [
    ('''	/* Stacks of tasks that moved away: dropped before this CPU sleeps. */
	kw_stack_drain();
''',
     '''	/* Stacks of tasks that moved away: dropped before this CPU sleeps. */
	kw_stack_drain();
	/*
	 * Let the host take its messages while no task waits for this CPU. Not
	 * kw_yield_to_host(): idle is in lazy TLB mode already and must stay so.
	 */
	if (tp_host_urgent() && !kw_irq_pending() && timeout != 0) {
		xchg(&tp_jit_ready[smp_processor_id()], 0);
		wasm_yield();
		timeout = wasm_timer_timeout();
	}
'''),
    ('''/*
 * A restored snapshot, on CPU 0 before the others start again: what their
 * words held''',
     '''static int __init tp_publish_irq_words(void)
{
	int cpu;

	BUILD_BUG_ON(NR_CPUS > 16);
	for_each_possible_cpu(cpu)
		tp_jit_ready[16 + cpu] = (u32)(unsigned long)kw_irq_word_of(cpu);
	return 0;
}
early_initcall(tp_publish_irq_words);

/*
 * A restored snapshot, on CPU 0 before the others start again: what their
 * words held'''),
])

print(f'Applied kw-v26-linux (race-safe host doorbell, event-driven yield) to {ksrc}')
