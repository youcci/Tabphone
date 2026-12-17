# SPDX-License-Identifier: GPL-3.0-or-later
"""Install bounded startup diagnostics into a disposable Carryseed source copy."""
from pathlib import Path
import shutil,sys

root=Path(sys.argv[1])
if not root.name.endswith('-waits'):raise ValueError('Require a diagnostic staging directory')
kernel=root/'kernel'
shutil.copyfile('boot-waits.h',kernel/'boot-waits.h')

def patch(name,*edits):
    p=kernel/name
    src=p.read_text()
    for before,after in edits:
        if src.count(before)!=1:raise ValueError(f'Check {name} at {before}')
        src=src.replace(before,after)
    i=src.index('#include ')
    p.write_text(src[:i]+'#include "boot-waits.h"\n'+src[i:])

patch('proc.cpp',
    ('  pid_t host = setexec ? 0 : fork_guest();','''  if(!setexec)bootwait::launch(pid,gpath,argv,(flags & 0x80)!=0);
  else bootwait::mark(pid,bootwait::replacing);
  pid_t host = setexec ? 0 : fork_guest();
  if(!setexec)bootwait::mark(pid,host<0?bootwait::failed:host?bootwait::forked:bootwait::child);'''),
    ('  // posix_spawn with START_SUSPENDED: hold until task_resume/pid_resume.', '''  if(strstr(path_buf,"/xpcproxy"))bootwait::mark(self_pid(),bootwait::ready);
  // posix_spawn with START_SUSPENDED: hold until task_resume/pid_resume.'''),
    ('  threads::GuestRegs r{};\n  r.pc = dyld.entry;', '''  if(strstr(path_buf,"/xpcproxy"))bootwait::mark(self_pid(),bootwait::activeProxy);
  threads::GuestRegs r{};
  r.pc = dyld.entry;'''),
    ('void on_exit(int status) {\n  if (!g) return;', '''void on_exit(int status) {
  if (!g) return;
  bootwait::mark(self_pid(),bootwait::gone);'''),
    ('void init_first(int32_t pid) {','void init_first(int32_t pid) {\n  bootwait::init(pid);'),
    ('    log_program(base ? base + 1 : path_buf);','    log_program(base ? base + 1 : path_buf);\n    bootwait::program(base ? base + 1 : path_buf, self_pid());'),
    ('bool poll_children() {','bool poll_children() {\n  if(self_pid()==1)bootwait::sample();'))
patch('trap.cpp',
    ('    uint64_t kr = mach(c, n, a);','    bootwait::Call pending(c.th ? c.th->host_tid : 0,-n);\n    uint64_t kr = mach(c, n, a);'),
    ('  Sys r = bsd(c, n, a);','  bootwait::Call pending(c.th ? c.th->host_tid : 0,n);\n  Sys r = bsd(c, n, a);'))
patch('ipc.cpp',
    ('            enqueue(dest_id, m);','''            if (m->reply_port && m->reply_port < kMaxPorts) {
              const int t = g->ports[dest_id].recv_task;
              bootwait::reply(m->reply_port,g->ports[m->reply_port].gen,t>=0?g->tasks[t].pid:0);
            }
            enqueue(dest_id, m);'''),
    ('        meta = prepare_copyout_msg(m, id);','''        bootwait::reply(id,p.gen,0);
        if (m->reply_port && m->reply_port < kMaxPorts)
          bootwait::reply(m->reply_port,g->ports[m->reply_port].gen,g->tasks[g_task].pid);
        meta = prepare_copyout_msg(m, id);'''),
    ('        waitp_ptr = &waitp;','''        bootwait::wait(e->port,waitp.gen,e->pset,timeout_ms>=0);
        waitp_ptr = &waitp;'''))
