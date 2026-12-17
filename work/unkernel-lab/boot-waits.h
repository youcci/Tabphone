// SPDX-License-Identifier: GPL-3.0-or-later
// Diagnostic kernel only. No message bodies, register values, addresses or
// process identifiers are logged. Port correlations use the existing IPC lock.
#pragma once
#include "log.h"
#include "shm.h"
#include "trap.h"
#include <atomic>
#include <cstring>
#include <ctime>
#include <unistd.h>

namespace idroid::bootwait {
inline constexpr const char* labels[] = {
  "other", "launchd", "SpringBoard", "backboardd", "runningboardd",
  "notifyd", "cfprefsd", "logd", "securityd", "lsd", "chronod",
  "containermanagerd", "posterboard", "PosterBoard", "UserEventAgent",
  "mobileassetd", "audiomxd", "mediaserverd", "distnoted", "powerd",
  "fseventsd", "configd", "tccd", "dasd", "locationd", "iconservicesagent",
  "xpcproxy", "timed", "fairplayd", "aggregated", "diagnosticd",
};
#if defined(TABPHONE_STEPS_ONLY)
inline constexpr unsigned slots=1, pids=2048, ports=1;
#else
inline constexpr unsigned slots=8192, pids=2048, ports=65536;
#endif
struct Peer { uint32_t generation, to; };
struct Table {
  std::atomic<unsigned> done;
  std::atomic<unsigned> role[pids];
  std::atomic<unsigned> jobs[pids];
  std::atomic<unsigned> steps[pids];
  std::atomic<uint64_t> pending[slots];
  Peer target[ports];
};
inline Table* table;
inline int leader;
inline uint32_t owner;
inline uint64_t start;
inline thread_local uint64_t sequence;
inline thread_local std::atomic<uint64_t>* active;
static_assert(std::atomic<uint64_t>::is_always_lock_free);

inline uint64_t now() {
  timespec t{};
  clock_gettime(CLOCK_MONOTONIC, &t);
  return static_cast<uint64_t>(t.tv_sec)*1000+t.tv_nsec/1000000;
}
inline void init(int pid) {
  if(pid==1) {
    table=shm::make<Table>();
    start=now();
  }
}
enum Job : unsigned {
  proxy=1, rbs=2, ui=4, board=8, forked=16, child=32, began=64, ready=128,
  activeProxy=256, replacing=512, second=1024, gone=2048, held=4096, failed=8192
};
inline void mark(unsigned pid,unsigned flags) {
  if(table&&pid<pids&&!table->done.load(std::memory_order_relaxed))
    table->jobs[pid].fetch_or(flags,std::memory_order_relaxed);
}
inline void step(unsigned pid,unsigned stage) {
  if(table&&pid<pids&&!table->done.load(std::memory_order_relaxed))
    table->steps[pid].store(stage,std::memory_order_relaxed);
}
inline void launch(unsigned pid,const char* path,char* const* args,bool suspended) {
  if(!table||pid>=pids||table->done.load(std::memory_order_relaxed))return;
  unsigned bits=strstr(path,"/xpcproxy")?proxy:0;
  auto check=[&](const char* s) {
    if(strstr(s,"runningboard")||strstr(s,"RunningBoard"))bits|=rbs;
    if(strstr(s,"SpringBoard")||strstr(s,"springboard"))bits|=ui;
    if(strstr(s,"backboard"))bits|=board;
  };
  check(path);
  if((bits&proxy)&&args)for(unsigned i=0;i<5&&args[i];i++)check(args[i]);
  if(bits)mark(pid,bits|(suspended?held:0));
}
inline void jobs(unsigned round) {
  unsigned total=0,incomplete=0,preexec=0,stopped=0,exited=0;
  for(unsigned i=1;i<pids;i++) {
    unsigned j=table->jobs[i].load(std::memory_order_relaxed);
    if(!j)continue;
    if(j&(rbs|ui|board))logf("BOOTJOB %u %s %u",round,
      (j&rbs)?"runningboardd":(j&ui)?"SpringBoard":"backboardd",j);
    if(!(j&proxy))continue;
    ++total;
    if(j&second)continue;
    ++incomplete;
    if(incomplete<=8)logf("BOOTSTEP %u %u %u",round,j,table->steps[i].load(std::memory_order_relaxed));
    if(!(j&began))++preexec;
    if((j&ready)&&!(j&activeProxy))++stopped;
    if(j&gone)++exited;
  }
  logf("BOOTPROXY %u %u %u %u %u %u",round,total,incomplete,preexec,stopped,exited);
}
inline void program(const char* name, unsigned pid) {
  active=nullptr;
  owner=0;
  if(!table||pid>=pids||table->done.load(std::memory_order_relaxed))return;
  leader=gettid();
  if(leader>0&&static_cast<unsigned>(leader)<slots)table->pending[leader].store(0,std::memory_order_relaxed);
  mark(pid,!strcmp(name,"xpcproxy")?began:second);
  unsigned role=0;
  for(unsigned i=1;i<sizeof(labels)/sizeof(labels[0]);i++)if(!strcmp(name,labels[i]))role=i;
  table->role[pid].store(role,std::memory_order_relaxed);
  if(role) {
    owner=pid;
#if defined(TABPHONE_STEPS_ONLY)
    if(role<2||role>4)return;
#endif
    logf("BOOTEXEC %u %s",static_cast<unsigned>(now()-start),labels[role]);
  }
}

// Each guest thread publishes one atomic record. Equal sequence numbers
// across successive samples indicate a single call spanning both polls.
struct Call {
  std::atomic<uint64_t>* cell=nullptr;
  Call(int tid, int code) {
    if(!owner||tid<=0||static_cast<unsigned>(tid)>=slots||!code||code<-511||code>1023||
       table->done.load(std::memory_order_relaxed))return;
    active=cell=&table->pending[tid];
    cell->store((++sequence<<38)|(static_cast<uint64_t>(tid==leader)<<22)|
                (static_cast<uint64_t>(code+512)<<11)|owner,std::memory_order_relaxed);
  }
  ~Call() {
    if(cell&&active==cell) {
      cell->store(0,std::memory_order_relaxed);
      active=nullptr;
    }
  }
};
inline void reply(uint32_t port,uint32_t gen,unsigned pid) {
  if(table&&port&&port<ports&&!table->done.load(std::memory_order_relaxed))
    table->target[port]={gen,pid<pids?pid:0};
}
inline void wait(uint32_t port,uint32_t gen,bool set,bool timed) {
  if(!active||!table||port>=ports)return;
  const Peer p=table->target[port];
  const uint64_t to=(!set&&p.generation==gen)?p.to:0;
  const unsigned kind=(set?3:1)+(timed?1:0);
  const uint64_t mask=((uint64_t{1}<<15)-1)<<23;
  active->store((active->load(std::memory_order_relaxed)&~mask)|(to<<23)|
                (static_cast<uint64_t>(kind)<<34),std::memory_order_relaxed);
}

// Only launchd's existing process observer calls this. The procedure does
// no I/O while holding a process or IPC lock. All times are guest elapsed ms.
inline void sample() {
  static unsigned round;
  constexpr unsigned deadlines[]={9000,13000,18000,26000,35000};
  if(!table||owner!=1||round>=sizeof(deadlines)/sizeof(deadlines[0]))return;
  const unsigned elapsed=static_cast<unsigned>(now()-start);
  if(elapsed<deadlines[round])return;
  static uint64_t previous[slots];
  struct Group { unsigned role, peer, kind, primary;int call;unsigned count,held; };
  static Group rows[256];
  unsigned n=0,miss=0;
  ++round;
  jobs(round);
  for(unsigned i=1;i<slots;i++) {
    uint64_t word=table->pending[i].load(std::memory_order_relaxed);
    bool same=word==previous[i];
    previous[i]=word;
    if(!word)continue;
    unsigned role=table->role[word&2047].load(std::memory_order_relaxed);
    if(!role)continue;
    unsigned peer=table->role[(word>>23)&2047].load(std::memory_order_relaxed);
    unsigned primary=(word>>22)&1, kind=(word>>34)&15;
    int code=static_cast<int>((word>>11)&2047)-512;
    unsigned j=0;
    while(j<n&&(rows[j].role!=role||rows[j].peer!=peer||rows[j].primary!=primary||
          rows[j].call!=code||rows[j].kind!=kind))++j;
    if(j==256){++miss;continue;}
    if(j==n)rows[n++]={role,peer,kind,primary,code,0,0};
    ++rows[j].count;
    if(same)++rows[j].held;
  }
  for(unsigned j=0;j<n;j++){
    const Group& r=rows[j];
    const char* op=r.call<0?trap::mach_name(-r.call):trap::bsd_name(r.call);
    logf("BOOTWAIT %u %s %c %s %u %s %u %u",round,labels[r.role],
         r.primary?'L':'W',op,r.kind,labels[r.peer],r.count,r.held);
  }
  logf("BOOTROUND %u %u %u %u",round,elapsed,n,miss);
  if(round==sizeof(deadlines)/sizeof(deadlines[0]))table->done.store(1);
}
}  // namespace idroid::bootwait
