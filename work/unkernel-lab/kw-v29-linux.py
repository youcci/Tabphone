# SPDX-License-Identifier: GPL-2.0-only
"""Linux kernel patch for Tabphone v29 (runs kw-v27-linux.py first, with the
same arguments). Each switch is 1 unless set to 0; with all three at 0 the tree
is kw-v27-linux.py's.

KW_V29_LINUX_BARRIERS  (unkernel #411 a7fd3fa and #469 2615184)
  Binaryen 133's -O2 deletes every atomic.fence, so SMP kernels up to v28 had
  none of their barriers: lower this one with 134.a (WASM_OPT). With them back,
  the needless ones go: smp_load_acquire() and smp_store_release() are Wasm's
  seq_cst load and store, and _acquire and _release RMWs take no fence. The
  others are a seq_cst store and load of a word in the running task's
  thread_info, not atomic.fence, which V8 compiles to mfence on x86-64.
  smp_mb__before_atomic() and smp_mb__after_atomic() stay full barriers: a
  compare-and-swap that fails is none on arm64 (__wake_q_add()).
  kw_park_hold() relied on the fence in smp_load_acquire(): see arch_cpu_idle().
KW_V29_LINUX_SCHED_CLOCK
  - A CPU brought up after boot gets its fair server (#359 3e0f3ce). Without it
    one SCHED_FIFO task that never sleeps starves all others on CPUs 1 and up.
  - cond_resched() on CPU 0, whose host serves the devices, yields when its last
    yield was 20 ms ago (#262 1c94328). User code yields on the same clock, at
    its own shorter tp_yield_*_us, so while it runs this adds no yield.
  - Receiving a vsock packet never waits for memory, and reclaim never waits for
    a 9p server (#417 e294bb4). v27's retry after one jiffy stays.
  - The spare percpu chunks (#215 15a9637) are in the base already: only checked.
KW_V29_LINUX_BOOTID
  add_vmfork_randomness() forgets kernel.random.boot_id, so that each resume of
  a snapshot (Instant Boot) has one of its own.

No import or export changes.
"""
import os
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent


def flag(name):
    value = os.environ.get(name, '1')
    if value not in ('0', '1'):
        raise ValueError(f'{name} must be 0 or 1, not {value!r}')
    return value == '1'


BARRIERS = flag('KW_V29_LINUX_BARRIERS')
SCHED_CLOCK = flag('KW_V29_LINUX_SCHED_CLOCK')
BOOTID = flag('KW_V29_LINUX_BOOTID')

subprocess.run([sys.executable, str(here / 'kw-v27-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


if BARRIERS:
    edit('arch/wasm/include/asm/barrier.h', [
        ('''#define __mb()	__atomic_thread_fence(__ATOMIC_SEQ_CST)
#define __rmb()	__atomic_thread_fence(__ATOMIC_ACQ_REL)
#define __wmb()	__atomic_thread_fence(__ATOMIC_ACQ_REL)

#if defined(CONFIG_SMP) && !defined(__ASSEMBLER__)
''',
         '''#ifndef CONFIG_SMP
#define __mb()	__atomic_thread_fence(__ATOMIC_SEQ_CST)
#define __rmb()	__atomic_thread_fence(__ATOMIC_ACQ_REL)
#define __wmb()	__atomic_thread_fence(__ATOMIC_ACQ_REL)
#elif !defined(__ASSEMBLER__)
#include <asm/asm.h>

/*
 * A full barrier without atomic.fence, which V8 compiles to mfence on
 * x86-64: a seq_cst store, then a seq_cst load, of a word only this task
 * uses (thread_info's mb, in the task that runs; its value is always 0).
 *
 * - x86-64: the store is an xchg, a full barrier by itself, as the locked
 *   add to the stack is in Linux's own smp_mb(); the load is a mov.
 * - arm64: the store is a stlr (V8) or an RMW with release semantics
 *   (JavaScriptCore) and the load an ldar. Every earlier access is ordered
 *   before the stlr, the stlr before the ldar (RCsc), and the ldar before
 *   every later access; the order is transitive, so this is a dmb ish. An
 *   RMW alone would not do: without LSE it is ldaxr/stlxr, and a later load
 *   may pass the stlxr. Nor would the store or the load alone.
 * - The compilers (clang, Binaryen, the engines) move no access down past
 *   the store, none up past the load, and do not reorder the two.
 *
 * Wasm has nothing weaker that orders plain loads (or stores) among
 * themselves, so __rmb() and __wmb() are the same.
 */
#define KW_THREAD_INFO_MB	24	/* offsetof(struct thread_info, mb) */

/* In asm, as clang does not fold the offset into an atomic access. */
#define __kw_mb()							\\
	__asm__ __volatile__ (						\\
		"global.get current\\n\\t"				\\
		"i32.const 0\\n\\t"					\\
		"i32.atomic.store %0\\n\\t"				\\
		"global.get current\\n\\t"				\\
		"i32.atomic.load %0\\n\\t"				\\
		"drop\\n\\t"						\\
		: : "i" (KW_THREAD_INFO_MB) : "memory")

#define __mb()	__kw_mb()
#define __rmb()	__kw_mb()
#define __wmb()	__kw_mb()
#endif

#if defined(CONFIG_SMP) && !defined(__ASSEMBLER__)
/*
 * Wasm atomic loads and stores are seq_cst, so they are acquire and release
 * by themselves (on x86-64 a plain mov and an xchg, on arm64 ldar and stlr),
 * without the barrier that asm-generic adds.
 *
 * smp_mb__before_atomic() and smp_mb__after_atomic() stay asm-generic's full
 * barriers, although a Wasm RMW is seq_cst: that orders it among the atomic
 * accesses, not the plain ones around it. On x86-64 every RMW is a full
 * barrier, but on arm64 a compare-and-swap that fails is only an acquire
 * (__wake_q_add() relies on the barrier then), and without LSE engines emit
 * ldaxr/stlxr, which lets a later load pass an earlier store. The _acquire
 * and _release RMWs need no barrier (asm/atomic.h).
 */
#define __smp_load_acquire(p)						\\
({									\\
	typeof(p) ___p = (p);						\\
	__unqual_scalar_typeof(*___p) ___v;				\\
	compiletime_assert_atomic_type(*___p);				\\
	___v = __atomic_load_n(						\\
		(const volatile __unqual_scalar_typeof(*___p) *)___p,	\\
		__ATOMIC_SEQ_CST);					\\
	(typeof(*___p))___v;						\\
})

#define __smp_store_release(p, v)					\\
do {									\\
	typeof(p) ___p = (p);						\\
	compiletime_assert_atomic_type(*___p);				\\
	__atomic_store_n(						\\
		(volatile __unqual_scalar_typeof(*___p) *)___p,		\\
		(__unqual_scalar_typeof(*___p))(v),			\\
		__ATOMIC_SEQ_CST);					\\
} while (0)

'''),
    ])
    edit('arch/wasm/include/asm/atomic.h', [
        ('''#include <asm/cmpxchg.h>
''', '''#include <linux/compiler.h>
#include <asm/cmpxchg.h>
'''),
        ('''#define ATOMIC64_INIT(i) { (i) }
''',
         '''/*
 * Every Wasm RMW is seq_cst, so also acquire and release: the _acquire and
 * _release forms made from _relaxed ones (linux/atomic/atomic-arch-fallback.h)
 * need no fence of their own.
 */
#define __atomic_acquire_fence()		barrier()
#define __atomic_release_fence()		barrier()

#define ATOMIC64_INIT(i) { (i) }
'''),
    ])
    edit('arch/wasm/include/asm/thread_info.h', [
        ('''	unsigned long		syscall_work;	/* SYSCALL_WORK_ flags */
''',
         '''	unsigned long		syscall_work;	/* SYSCALL_WORK_ flags */
#ifdef CONFIG_SMP
	unsigned int		mb;		/* __mb()'s own word (asm/barrier.h) */
#endif
'''),
    ])
    edit('arch/wasm/include/asm/smp.h', [
        ('''	/* The release store is plain: order it before the read (Dekker with kw_csd_lock_wait()). */
	__atomic_thread_fence(__ATOMIC_SEQ_CST);
''',
         '''	/*
	 * Dekker with kw_csd_lock_wait(): smp_store_release() is a seq_cst
	 * store (asm/barrier.h), which this seq_cst load cannot pass.
	 */
'''),
    ])
    edit('arch/wasm/kernel/smp.c', [
        ('''static DECLARE_COMPLETION(cpu_running);
''',
         '''/* asm/barrier.h comes before struct thread_info. */
static_assert(offsetof(struct thread_info, mb) == KW_THREAD_INFO_MB);

static DECLARE_COMPLETION(cpu_running);
'''),
    ])
    edit('arch/wasm/kernel/irq.c', [
        ('''	if (unlikely(READ_ONCE(kw_park_final))) {
''', '''	if (unlikely(smp_load_acquire(&kw_park_final))) {
'''),
    ])
    edit('arch/wasm/kernel/park.c', [
        ('''	 * CPU read before the acquire above.
''', '''	 * CPU read with an acquire in arch_cpu_idle().
'''),
    ])

if SCHED_CLOCK:
    if 'pcpu_create_chunk_unlocked' not in (ksrc / 'mm/percpu-km.c').read_text():
        raise ValueError('mm/percpu-km.c keeps no spare SMP chunk: this base lacks unkernel #215')

    # The fair server.
    edit('kernel/sched/sched.h', [
        ('''extern void sched_init_dl_servers(void);
''', '''extern void sched_init_dl_servers(void);
extern void sched_init_dl_servers_cpu(unsigned int cpu, bool late);
'''),
    ])
    edit('kernel/sched/core.c', [
        ('''	sched_smt_present_inc(cpu);
	set_cpu_active(cpu, true);
''',
         '''	sched_smt_present_inc(cpu);
	/*
	 * A real-time task placed on the CPU once it is active must not keep
	 * this thread off it before its fair server exists.
	 */
	preempt_disable();
	set_cpu_active(cpu, true);
	if (sched_smp_initialized)
		sched_init_dl_servers_cpu(cpu, true);
	preempt_enable();
'''),
    ])
    edit('kernel/sched/deadline.c', [
        ('''void sched_init_dl_servers(void)
{
	int cpu;
	struct rq *rq;
	struct sched_dl_entity *dl_se;

	for_each_online_cpu(cpu) {
		u64 runtime =  50 * NSEC_PER_MSEC;
		u64 period = 1000 * NSEC_PER_MSEC;

		rq = cpu_rq(cpu);

		guard(rq_lock_irq)(rq);
		update_rq_clock(rq);

		dl_se = &rq->fair_server;

		WARN_ON(dl_server(dl_se));

		dl_server_apply_params(dl_se, runtime, period, 1);

		dl_se->dl_server = 1;
		dl_se->dl_defer = 1;
		setup_new_dl_entity(dl_se);

#ifdef CONFIG_SCHED_CLASS_EXT
		dl_se = &rq->ext_server;

		WARN_ON(dl_server(dl_se));

		dl_server_apply_params(dl_se, runtime, period, 1);

		dl_se->dl_server = 1;
		dl_se->dl_defer = 1;
		setup_new_dl_entity(dl_se);

		/*
		 * No BPF scheduler is loaded at boot, so the ext_server has no
		 * tasks to protect. Detach its bandwidth reservation, it will
		 * be attached when a BPF scheduler is loaded.
		 */
		dl_server_detach_bw(dl_se);
#endif
	}
}
''',
         '''/*
 * Also called by sched_cpu_activate() for a CPU brought up after
 * sched_init_smp() (@late; maxcpus=, or an arch that brings up its CPUs
 * late): without its fair server, one RT task that never sleeps would keep
 * every fair task of that CPU from running.
 */
void sched_init_dl_servers_cpu(unsigned int cpu, bool late)
{
	u64 runtime =  50 * NSEC_PER_MSEC;
	u64 period = 1000 * NSEC_PER_MSEC;
	struct rq *rq = cpu_rq(cpu);
	struct sched_dl_entity *dl_se;

	guard(rq_lock_irq)(rq);
	update_rq_clock(rq);

	dl_se = &rq->fair_server;

	if (dl_server(dl_se)) {
		/* A CPU brought up again (CPU hotplug) keeps its fair server. */
		WARN_ON_ONCE(!late);
	} else if (dl_server_apply_params(dl_se, runtime, period, 1)) {
		printk_deferred(KERN_WARNING
				"sched: CPU %u: no deadline bandwidth for its fair server, so a real-time task that never sleeps can starve its fair tasks; leave 5%% of a CPU free (SCHED_DEADLINE, sched_rt_runtime_us) when it comes up\\n",
				cpu);
	} else {
		dl_se->dl_server = 1;
		dl_se->dl_defer = 1;
		setup_new_dl_entity(dl_se);
		/* Fair tasks queued before it existed did not start it. */
		if (late && rq->cfs.h_nr_queued)
			dl_server_start(dl_se);
	}

#ifdef CONFIG_SCHED_CLASS_EXT
	dl_se = &rq->ext_server;

	/* And its ext server. */
	if (dl_server(dl_se)) {
		WARN_ON_ONCE(!late);
		return;
	}

	/*
	 * No room for its transient reservation: left unset rather than set
	 * up without bandwidth.
	 */
	if (dl_server_apply_params(dl_se, runtime, period, 1))
		return;

	dl_se->dl_server = 1;
	dl_se->dl_defer = 1;
	setup_new_dl_entity(dl_se);

	/*
	 * No BPF scheduler is loaded at boot, so the ext_server has no
	 * tasks to protect. Detach its bandwidth reservation, it will
	 * be attached when a BPF scheduler is loaded. (A CPU brought up
	 * late while one is loaded gets this boot-time state too.)
	 */
	dl_server_detach_bw(dl_se);
#endif
}

void sched_init_dl_servers(void)
{
	int cpu;

	for_each_online_cpu(cpu)
		sched_init_dl_servers_cpu(cpu, false);
}
'''),
    ])

    # The yield of cond_resched().
    edit('arch/wasm/include/asm/irq.h', [
        ('''#define TP_BELL_REENTER		16U
''', '''#define TP_BELL_REENTER		16U
/* A long system call on CPU 0: yield if the last yield was 20 ms ago (traps.c). */
bool tp_kernel_yield(void);
'''),
    ])
    edit('arch/wasm/kernel/traps.c', [
        ('''static void do_user_interrupt(struct pt_regs *regs)
{
''',
         '''/*
 * Always KW_YIELD_NS, not the shorter tp_yield_cpu0_us of a touch: the clock is
 * user mode's too, so code that keeps returning there never yields here.
 */
bool tp_kernel_yield(void)
{
	if (raw_smp_processor_id() ||
	    wasm_cpu_clock_get_monotonic() - last_yield_ns < KW_YIELD_NS)
		return false;
	tp_yield_to_host(0);
	return true;
}

static void do_user_interrupt(struct pt_regs *regs)
{
'''),
    ])
    edit('arch/wasm/kernel/irq.c', [
        (''' * run on this one; and the OOM reaper a timer).
 */
''', ''' * run on this one; and the OOM reaper a timer).
 *
 * CPU 0 then yields to the host now and then, or the host could deliver no
 * console input, touch or packet until the loop ends.
 */
'''),
        ('''	if (kw_irq_due())
		kw_resched_take_irqs();
}
''', '''	if (kw_irq_due())
		kw_resched_take_irqs();
	if (tp_kernel_yield() && kw_irq_due())
		kw_resched_take_irqs();
}
'''),
    ])
    # A kthread yields there as well, and is in lazy TLB mode already.
    edit('arch/wasm/mm/tlb.c', [
        (''' * flusher marked it, before it runs user code again.
 */
''', ''' * flusher marked it, before it runs user code again. A kthread that yields
 * in cond_resched() may be lazy already, and stays so.
 */
'''),
        ('''	smp_store_release(this_cpu_ptr(&kw_tlb_lazy), 1);
	wasm_yield();
	this_cpu_write(kw_tlb_lazy, 0);
''', '''	bool was_lazy = this_cpu_read(kw_tlb_lazy);

	smp_store_release(this_cpu_ptr(&kw_tlb_lazy), 1);
	wasm_yield();
	if (was_lazy)
		return;
	this_cpu_write(kw_tlb_lazy, 0);
'''),
    ])

    # vsock and 9p without memory.
    edit('net/vmw_vsock/kwvsock.c', [
        (''' * A packet whose skb cannot be allocated stays with the host and is retried
 * a little later. The host keeps each packet within the size given at init,
 * so every skb is linear and below PAGE_ALLOC_COSTLY_ORDER.
''', ''' * It never waits for memory, since the memory may only come back with the
 * help of a packet that waits here (host file systems run over this device):
 * a packet whose skb cannot be allocated stays with the host and is retried
 * a little later. The host keeps each packet within the size given at init,
 * for a linear skb of at most PAGE_ALLOC_COSTLY_ORDER.
'''),
        ('''#include <linux/notifier.h>
''', '''#include <linux/notifier.h>
#include <linux/sched/mm.h>
'''),
        ('''	void *tx_bounce;		/* a nonlinear packet's payload, made linear */
''', '''	void *tx_bounce;		/* a nonlinear packet's payload, made linear */
	void *rx_bounce;		/* a packet on its way into a nonlinear skb */
'''),
        ('''static void kwvsock_rx_work(struct work_struct *work)
{
	int n;
''', '''/*
 * An skb for a packet of @len bytes, without waiting for memory: a task that
 * holds memory, or that the OOM killer chose, may itself wait for a packet
 * behind this one (a page of a host file system). GFP_ATOMIC may use the part
 * of the reserves that is there for this. Without a free run of pages for a
 * linear skb the payload goes into whatever pages there are.
 */
static struct sk_buff *kwvsock_rx_alloc(u32 len)
{
	gfp_t gfp = GFP_ATOMIC | __GFP_NOWARN;
	struct sk_buff *skb = virtio_vsock_alloc_linear_skb(len, gfp);

	if (!skb && len > SKB_WITH_OVERHEAD(PAGE_SIZE))
		skb = __virtio_vsock_alloc_skb_with_frags(VIRTIO_VSOCK_SKB_HEADROOM,
							  len - VIRTIO_VSOCK_SKB_HEADROOM, gfp);
	return skb;
}

/* Take the host's next packet, of @len bytes, into @skb: header and payload. */
static void kwvsock_rx_copy(struct sk_buff *skb, u32 len)
{
	if (!skb_is_nonlinear(skb)) {
		/* The header lands in the headroom, the payload at skb->data. */
		wasm_driver_vsock_recv(skb->head, len);
		return;
	}
	wasm_driver_vsock_recv(kwvsock.rx_bounce, len);
	memcpy(skb->head, kwvsock.rx_bounce, VIRTIO_VSOCK_SKB_HEADROOM);
	/* skb_store_bits() goes by the length, which is set again later. */
	skb->len = skb->data_len;
	skb_store_bits(skb, 0, kwvsock.rx_bounce + VIRTIO_VSOCK_SKB_HEADROOM, skb->data_len);
	skb->len = 0;
}

static void kwvsock_rx_work(struct work_struct *work)
{
	unsigned int noreclaim;
	int n;
'''),
        ('''		skb = virtio_vsock_alloc_linear_skb(len, GFP_KERNEL);
''', '''		skb = kwvsock_rx_alloc(len);
'''),
        ('''		/* The header lands in the headroom, the payload at skb->data. */
		wasm_driver_vsock_recv(skb->head, len);
		hdr =''', '''		kwvsock_rx_copy(skb, len);
		hdr ='''),
        ('''		/* NULL: global mode, as virtio-vsock (no local-mode namespaces). */
		virtio_transport_recv_pkt(&kwvsock_transport, skb, NULL);
''', '''		/*
		 * NULL: global mode, as virtio-vsock (no local-mode namespaces).
		 * The few small allocations below (an answer, a connection's
		 * socket) must not wait for memory either.
		 */
		noreclaim = memalloc_noreclaim_save();
		virtio_transport_recv_pkt(&kwvsock_transport, skb, NULL);
		memalloc_noreclaim_restore(noreclaim);
'''),
        ('''	if (!kwvsock.tx_bounce)
		return -ENOMEM;
''', '''	kwvsock.rx_bounce = kvmalloc(KWVSOCK_RX_MAX, GFP_KERNEL);
	err = -ENOMEM;
	if (!kwvsock.tx_bounce || !kwvsock.rx_bounce)
		goto err_free;
'''),
        ('''err_free:
''', '''err_free:
	kvfree(kwvsock.rx_bounce);
'''),
    ])
    edit('include/net/9p/client.h', [
        ('''#include <linux/tracepoint-defs.h>
''', '''#include <linux/tracepoint-defs.h>
#include <linux/workqueue.h>
'''),
        (''' * @lock: protect @fids and @reqs
''', ''' * @lock: protect @fids, @reqs and @clunk_list
'''),
        (''' * @reqs: All active requests.
''', ''' * @reqs: All active requests.
 * @clunk_list: fids that memory reclaim dropped, for @clunk_work to clunk
 * @clunk_work: clunks the fids of @clunk_list
'''),
        ('''	struct idr reqs;

''', '''	struct idr reqs;

	struct hlist_head clunk_list;
	struct work_struct clunk_work;

'''),
    ])
    edit('net/9p/client.c', [
        ('''static int apply_client_options(''', '''static void p9_client_clunk_work(struct work_struct *work);

static int apply_client_options('''),
        ('''	idr_init(&clnt->reqs);
''', '''	idr_init(&clnt->reqs);
	INIT_HLIST_HEAD(&clnt->clunk_list);
	INIT_WORK(&clnt->clunk_work, p9_client_clunk_work);
'''),
        ('''	if (clnt->trans_mod)
		clnt->trans_mod->close(clnt);

	v9fs_put_trans(clnt->trans_mod);

	idr_for_each_entry(''', '''	/* Clunks that reclaim left behind still need the transport. */
	flush_work(&clnt->clunk_work);

	if (clnt->trans_mod)
		clnt->trans_mod->close(clnt);

	v9fs_put_trans(clnt->trans_mod);

	idr_for_each_entry('''),
        ('''int p9_client_clunk(struct p9_fid *fid)
{''', '''static int __p9_client_clunk(struct p9_fid *fid)
{'''),
        ('''EXPORT_SYMBOL(p9_client_clunk);
''', '''
static void p9_client_clunk_work(struct work_struct *work)
{
	struct p9_client *clnt = container_of(work, struct p9_client, clunk_work);
	struct hlist_node *p, *n;
	struct hlist_head head;

	spin_lock_irq(&clnt->lock);
	hlist_move_list(&clnt->clunk_list, &head);
	spin_unlock_irq(&clnt->lock);

	hlist_for_each_safe(p, n, &head)
		__p9_client_clunk(hlist_entry(p, struct p9_fid, dlist));
}

int p9_client_clunk(struct p9_fid *fid)
{
	struct p9_client *clnt = fid->clnt;
	unsigned long flags;

	/*
	 * Memory reclaim drops dentries and with them their fids. It must not
	 * wait for the server: the reply needs memory, and may need a task or
	 * a lock that is stuck in or behind this very reclaim.
	 */
	if (!(current->flags & PF_MEMALLOC))
		return __p9_client_clunk(fid);

	spin_lock_irqsave(&clnt->lock, flags);
	hlist_add_head(&fid->dlist, &clnt->clunk_list);
	spin_unlock_irqrestore(&clnt->lock, flags);
	queue_work(system_dfl_wq, &clnt->clunk_work);
	return 0;
}
EXPORT_SYMBOL(p9_client_clunk);
'''),
    ])

if BOOTID:
    edit('drivers/char/random.c', [
        ('''static BLOCKING_NOTIFIER_HEAD(vmfork_chain);
''', '''static BLOCKING_NOTIFIER_HEAD(vmfork_chain);
#if defined(CONFIG_KW_PARK) && defined(CONFIG_SYSCTL)
static u8 sysctl_bootid[UUID_SIZE];
#endif
'''),
        ('''		pr_notice("crng reseeded due to virtual machine fork\\n");
	}
''', '''		pr_notice("crng reseeded due to virtual machine fork\\n");
	}
#if defined(CONFIG_KW_PARK) && defined(CONFIG_SYSCTL)
	/* The next reader makes a new one. The tasks are still parked, so none reads now. */
	memset(sysctl_bootid, 0, sizeof(sysctl_bootid));
#endif
'''),
    ])

print(f'Applied kw-v29-linux (barriers={BARRIERS:d}, sched_clock={SCHED_CLOCK:d}, bootid={BOOTID:d}) to {ksrc}')
