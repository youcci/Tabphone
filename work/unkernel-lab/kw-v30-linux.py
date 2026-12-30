# SPDX-License-Identifier: GPL-2.0-only
"""Apply v29, then pithings/unkernel #531 (4d41ba86056736c219b9969fe72078a3e51c37cd).
KW_V30_LINUX_PARK_FIX=0 leaves the Linux tree exactly as v29 produced it.
"""
import os
from pathlib import Path
import subprocess
import sys

enabled = os.environ.get('KW_V30_LINUX_PARK_FIX', '1')
if enabled not in ('0', '1'):
    raise ValueError('KW_V30_LINUX_PARK_FIX must be 0 or 1')
subprocess.run([sys.executable, str(Path(__file__).with_name('kw-v29-linux.py')),
                *sys.argv[1:]], check=True)
if enabled == '0':
    sys.exit(0)

root = Path(sys.argv[1])
park = root / 'arch/wasm/kernel/park.c'
sched = root / 'kernel/sched/core.c'
files = {p: p.read_text() for p in (park, sched)}


def edit(path, before, after):
    if files[path].count(before) != 1:
        raise ValueError(f'Check {path}: expected one occurrence of {before!r}')
    files[path] = files[path].replace(before, after)


# kw_unpark ignores tasks that have already started resuming. Run the
# stoppers first on both ordinary park cycles and the snapshot restore path.
edit(park, '''static void kw_unpark_all(void)
{
	struct task_struct *g, *t;

	rcu_read_lock();
	for_each_process_thread(g, t)
		kw_unpark(t);''', '''/* SMP: a CPU's stopper (migration/N), by what sched_set_stop_task() gives it. */
static bool kw_park_is_stopper(struct task_struct *t)
{
	return IS_ENABLED(CONFIG_SMP) && (t->flags & PF_KTHREAD) &&
	       t->policy == SCHED_FIFO && t->rt_priority == MAX_RT_PRIO - 1;
}

/*
 * The stoppers first. A task that may not stay on its CPU has that CPU's
 * stopper move it (sched_stay_release()), with one work item per CPU, which
 * is free again only because the stopper runs before anything else there.
 * With the stopper still parked a second task would queue the item twice:
 * the stopper would then find it on its list for ever.
 */
static void kw_unpark_all(void)
{
	struct task_struct *g, *t;

	rcu_read_lock();
	if (IS_ENABLED(CONFIG_SMP))
		for_each_process_thread(g, t)
			if (kw_park_is_stopper(t))
				kw_unpark(t);
	for_each_process_thread(g, t)
		kw_unpark(t);''')
edit(park, ''' * woken early). Returns how many are left and names the first.''',
     ''' * woken early). One that has not run yet since the last cycle
 * (KW_PARK_RESUMING) counts as well: a user task has to park before the
 * stopper that may have to move it does (kw_unpark_all()). Returns how many
 * are left and names the first.''')
edit(park, '''		    !!(t->flags & PF_KTHREAD) != kthreads ||
		    READ_ONCE(t->thread.park_state) != KW_PARK_NONE)''',
     '''		    !!(t->flags & PF_KTHREAD) != kthreads ||
		    READ_ONCE(t->thread.park_state) == KW_PARK_PARKED)''')

# migration_cpu_stop() already drops the locks before complete_all().
edit(sched, '''			/* Held by its stack: it moves where it can (sched_stay_release()). */
			if (IS_ENABLED(CONFIG_ARCH_TASKS_STAY_ON_CPU) && pending)
				arch_stay_move(p);''', '''			/*
			 * Held by its stack again before the stopper ran: it
			 * moves where it can (sched_stay_release()). For a user
			 * task that may be after a sleep without end (and a
			 * PF_USER_WORKER, never in user mode, does not act on it
			 * at all), so do not have the caller wait
			 * (__set_cpus_allowed_ptr_locked()).
			 */
			if (IS_ENABLED(CONFIG_ARCH_TASKS_STAY_ON_CPU) && pending) {
				arch_stay_move(p);
				if (!(p->flags & PF_KTHREAD)) {
					p->migration_pending = NULL;
					complete = true;
				}
			}''')
for path, source in files.items():
    path.write_text(source)
print(f'Applied kw-v30-linux (#531) to {root}')
