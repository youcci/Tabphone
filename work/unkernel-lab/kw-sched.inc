// SPDX-License-Identifier: GPL-2.0-only
// Diagnostic SMP build only. Emit scheduling transitions for the leaders
// of five guest processes. Never collect arguments, registers or paths.
#include <asm/syscall.h>
#include <asm/wasm.h>
#include <asm/kwcpu.h>

#define TP_RECORDS 32768
struct tp_event {
	u32 sequence;
	u32 tag;
	u64 ns;
	u32 task;
	u32 pad;
	u64 retired;
};

struct tp_trace {
	u32 magic, capacity, words;
	atomic_t next;
	struct tp_event events[TP_RECORDS];
};
struct tp_trace tp_dispatch __aligned(64) = {
	.magic = 0x54505332, .capacity = TP_RECORDS,
	.words = sizeof(struct tp_event) / sizeof(u32)
};

static unsigned int tp_role(struct task_struct *p)
{
	// A concurrent rename may lose a label. Never take task_lock here.
	switch (READ_ONCE(p->comm[0])) {
	case 'S': return data_race(!strncmp(p->comm, "SpringBoard", TASK_COMM_LEN)) ? 1 : 0;
	case 'b': return data_race(!strncmp(p->comm, "backboardd", TASK_COMM_LEN)) ? 2 : 0;
	case 'M': return data_race(!strncmp(p->comm, "MobileTimer", TASK_COMM_LEN)) ? 3 : 0;
	case 'P': return data_race(!strncmp(p->comm, "Preferences", TASK_COMM_LEN)) ? 4 : 0;
	case 'i': return data_race(!strncmp(p->comm, "iconservicesage", TASK_COMM_LEN)) ? 5 : 0;
	default: return 0;
	}
}

static unsigned int tp_wait(struct task_struct *p)
{
	switch (syscall_get_nr(p, task_pt_regs(p))) {
	case __NR_futex: case __NR_futex_waitv: case __NR_futex_wait: return 1;
	case __NR_read: case __NR_readv: case __NR_pread64: return 2;
	case __NR_write: case __NR_writev: case __NR_pwrite64: return 3;
	case __NR_epoll_pwait: case __NR_epoll_pwait2:
	case __NR_ppoll: case __NR_pselect6: return 4;
	case __NR_nanosleep: case __NR_clock_nanosleep: return 5;
	case __NR_sendmsg: case __NR_sendto: case __NR_sendmmsg: return 6;
	case __NR_recvmsg: case __NR_recvfrom: case __NR_recvmmsg: return 7;
	case __NR_ioctl: return 8;
	case __NR_sched_yield: return 9;
	case NO_SYSCALL: return 10;
	default: return 11;
	}
}

static noinline void tp_event(struct task_struct *p, unsigned int type)
{
	unsigned int role, detail = 0, ticket;
	struct tp_event *row;

	if (p->pid != p->tgid || (p->flags & PF_KTHREAD))
		return;
	role = tp_role(p);
	if (!role)
		return;

	if (type == 3)
		detail = tp_wait(p);
	if (type == 5) {
		if (in_interrupt())
			detail = 6;
		else if (current->tgid == p->tgid)
			detail = 7;
		else
			detail = tp_role(current->group_leader);
	}
	// The separate publication word prevents a concurrent host read of
	// a partially filled reservation. The host rejects overwritten data.
	ticket = atomic_fetch_inc_relaxed(&tp_dispatch.next);
	row = &tp_dispatch.events[ticket & (TP_RECORDS - 1)];
	WRITE_ONCE(row->sequence, 0);
	row->ns = wasm_cpu_clock_get_monotonic();
	row->tag = role | (type << 4) | (detail << 8) | (raw_smp_processor_id() << 16);
	row->task = p->tgid;
	// kw_run has returned at context switch. Only subtract counters on
	// the same CPU across a matched switch-in and switch-out.
	row->retired = type <= 3 && wasm_kw_cpu ? wasm_kw_cpu->icount : 0;
	smp_store_release(&row->sequence, ticket + 1);
}
