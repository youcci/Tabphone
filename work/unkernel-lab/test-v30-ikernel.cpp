// SPDX-License-Identifier: GPL-3.0-or-later
// IKERNEL_TESTS=1 ./build-ikernel-v30.sh
// Links the whole staged kernel but its main and drives it through trap::bsd and real
// workqueue threads. Each test has a process of its own, and an alarm: most of what v30
// fixes shows as a hang. V30_TEST_GPU builds the GPU link's test, which needs gpu.cpp here.
#undef NDEBUG
#include <algorithm>
#include <cassert>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

#ifdef V30_TEST_GPU
#include "gpu.cpp"
#else
#include "ipc.cpp"
#include "iokit.cpp"
namespace idroid::ipc { void checked_destroy(uint32_t port); }
#define kobject_destroy checked_destroy  // threads.cpp's only call: a worker's port, as it exits
#include "threads.cpp"
#undef kobject_destroy
#include "gen/trap_names.inc"
#include "path.h"
#include "proc.h"
#endif

namespace idroid {
char g_exe_path[1024];  // the test replaces main.cpp
}

// ASan would unmap the kernel's signal stack at a thread's exit as its own. Kernel tables and
// workers that end as guest code does are no leaks.
extern "C" const char* __asan_default_options() { return "use_sigaltstack=0:detect_leaks=0"; }

static int tests;
static const char* only = "";  // run the tests whose name has this
template <typename F>
static void test(const char* name, F run) {
  if (!strstr(name, only)) return;
  fflush(stdout);
  const pid_t child = fork();
  assert(child >= 0);
  if (!child) {
    alarm(120);
    run();
    fflush(stdout);
    _exit(0);
  }
  int status;
  assert(waitpid(child, &status, 0) == child);
  if (!WIFEXITED(status) || WEXITSTATUS(status)) {
    printf("FAIL %s (%s %d)\n", name, WIFSIGNALED(status) ? "signal" : "exit",
           WIFSIGNALED(status) ? WTERMSIG(status) : WEXITSTATUS(status));
    exit(1);
  }
  ++tests;
  printf("PASS %s\n", name);
}

static bool readable(int fd, int ms) {
  pollfd p{fd, POLLIN, 0};
  return poll(&p, 1, ms) == 1;
}

#ifdef V30_TEST_GPU

namespace idroid::gpu {

// Answers every request with 42 and reports each connection it gains ('+') or loses ('-').
[[noreturn]] static void fake_host(int listener, int events) {
  std::vector<pollfd> fds{{listener, POLLIN, 0}};
  for (;;) {
    assert(poll(fds.data(), fds.size(), -1) > 0);
    if (fds[0].revents) {
      fds.push_back({accept(listener, nullptr, nullptr), POLLIN, 0});
      assert(write(events, "+", 1) == 1);
    }
    for (size_t i = 1; i < fds.size(); ++i) {
      if (!fds[i].revents) continue;
      gpulink::Request rq;
      if (read(fds[i].fd, &rq, sizeof rq) > 0) {
        gpulink::Reply rp{};
        rp.scalars_out = 1;
        rp.out[0] = 42;
        assert(write(fds[i].fd, &rp, sizeof rp) == sizeof rp);
      } else {
        ::close(fds[i].fd);
        fds.erase(fds.begin() + static_cast<long>(i--));
        assert(write(events, "-", 1) == 1);
      }
    }
  }
}

static char event_from(int fd) {
  char c = 0;
  return readable(fd, 5000) && read(fd, &c, 1) == 1 ? c : 0;
}

static void test_links() {
  rlimit was, now;
  assert(fileport::raise_open_files(was, now) && now.rlim_cur > fileport::kPrivate);
  g_host = "@tabphone-v30-" + std::to_string(getpid());
  sockaddr_un addr{};
  addr.sun_family = AF_UNIX;
  memcpy(addr.sun_path + 1, g_host.data() + 1, g_host.size() - 1);
  const int listener = socket(AF_UNIX, SOCK_SEQPACKET, 0);
  int events[2];
  assert(!bind(listener, reinterpret_cast<sockaddr*>(&addr),
               static_cast<socklen_t>(offsetof(sockaddr_un, sun_path) + g_host.size())));
  assert(!listen(listener, 8) && !pipe(events));
  const pid_t host = fork();
  assert(host >= 0);
  if (!host) fake_host(listener, events[1]);
  ::close(listener);
  ::close(events[1]);

  const int lowest = dup(0);
  ::close(lowest);
  uint64_t value = 0;
  assert(event_wait(1, 0, 0, &value) && value == 42);
  surface_lock(3, true);
  assert(event_from(events[0]) == '+' && event_from(events[0]) == '+');
  assert(g_plain.size() == 1);
  const int links[] = {g_display_fd, g_plain[0]};
  for (int fd : links) assert(fd >= fileport::kPrivate && (fcntl(fd, F_GETFD) & FD_CLOEXEC));
  const int next = dup(0);
  assert(next == lowest);  // nothing of the link's is left where the guest's descriptors go
  ::close(next);

  // The child gives its copies up at once and the parent's connections go on.
  int ready[2];
  assert(!pipe(ready));
  const pid_t child = fork();
  assert(child >= 0);
  if (!child) {
    reset_after_fork();
    for (int fd : links) assert(fcntl(fd, F_GETFD) < 0 && errno == EBADF);
    assert(g_display_fd == -1 && g_plain.empty());
    assert(write(ready[1], "r", 1) == 1);
    for (;;) pause();
  }
  assert(event_from(ready[0]) == 'r');
  event_signal(1, 2);
  surface_lock(3, false);
  assert(g_display_fd == links[0] && g_plain.size() == 1 && g_plain[0] == links[1]);
  assert(!readable(events[0], 50));
  for (int fd : links) ::close(fd);
  assert(event_from(events[0]) == '-' && event_from(events[0]) == '-');  // though the child still runs
  assert(waitpid(child, nullptr, WNOHANG) == 0);
  kill(child, SIGKILL);

  // Without room in the private range the link still works.
  now.rlim_cur = 256;
  assert(!setrlimit(RLIMIT_NOFILE, &now));
  g_display_fd = -1;
  assert(event_wait(1, 0, 0) && g_display_fd >= 0 && g_display_fd < 256);
  kill(host, SIGKILL);
}

}  // namespace idroid::gpu

int main() {
  test("GPU links: private descriptors, fork hands them back, fallback without room", idroid::gpu::test_links);
  puts("ALL V30 IKERNEL GPU LINK TESTS PASSED");
}

#else

using namespace idroid;
using namespace idroid::gen;
namespace d = idroid::darwin;
template <typename T>
static uint64_t addr(T* p) { return reinterpret_cast<uint64_t>(p); }

static void boot() {
  log_init();
  shm::init();
  ipc::init(1);
  proc::init_first(1);
#ifndef __SANITIZE_ADDRESS__  // its shadow is in the guest's range, above all that is mapped here
  vm::reserve_all();
#endif
}

static ucontext_t context;
static ThreadHost* host;
static trap::Sys call(int n, std::initializer_list<uint64_t> args) {
  if (!host) host = thread_prepare();
  uint64_t a[8]{};
  std::copy(args.begin(), args.end(), a);
  trap::Ctx c{&context, host};
  return trap::bsd(c, n, a);
}

// ---- V30_KQ_NONBLOCK ------------------------------------------------------------

struct Event {  // struct kevent
  uint64_t ident;
  int16_t filter;
  uint16_t flags;
  uint32_t fflags;
  int64_t data;
  uint64_t udata;
};

static void test_kqueue_flags() {
  boot();
  constexpr uint32_t kFionbio = 0x8004667e;
  constexpr int kGetfl = 3, kSetfl = 4;
  auto getfl = [](int fd) { return call(B_fcntl, {uint64_t(fd), kGetfl}); };
  int on = 1, off = 0;

  int low[16];  // the kernel's threads open files at the lowest numbers: keep q's from them
  for (int& fd : low) fd = dup(0);
  const int q = static_cast<int>(call(B_kqueue, {}).v0);
  for (int fd : low) close(fd);
  auto host_nonblocking = [&] { return (fcntl(q, F_GETFL) & O_NONBLOCK) != 0; };
  assert(getfl(q).v0 == d::O_RDWR_ && host_nonblocking());
  // XNU takes the flags and still answers ENOTTY.
  assert(call(B_fcntl, {uint64_t(q), kSetfl, d::O_NONBLOCK_ | d::O_APPEND_}).err == d::ENOTTY_);
  assert(getfl(q).v0 == (d::O_RDWR_ | d::O_NONBLOCK_ | d::O_APPEND_));
  assert(call(B_ioctl, {uint64_t(q), kFionbio, addr(&off)}).err == d::ENOTTY_);
  assert(getfl(q).v0 == (d::O_RDWR_ | d::O_APPEND_) && host_nonblocking());
  assert(call(B_ioctl, {uint64_t(q), kFionbio, addr(&on)}).err == d::ENOTTY_);
  assert(getfl(q).v0 == (d::O_RDWR_ | d::O_NONBLOCK_ | d::O_APPEND_));
  assert(call(B_fcntl, {uint64_t(q), kSetfl, 0}).err == d::ENOTTY_);
  assert(getfl(q).v0 == d::O_RDWR_ && host_nonblocking());

  // Anything else still changes its host file.
  int p[2];
  assert(!pipe(p));
  assert(!call(B_fcntl, {uint64_t(p[0]), kSetfl, d::O_NONBLOCK_}).err && (fcntl(p[0], F_GETFL) & O_NONBLOCK));
  assert(!call(B_ioctl, {uint64_t(p[0]), kFionbio, addr(&off)}).err && !(fcntl(p[0], F_GETFL) & O_NONBLOCK));
  assert(call(B_fcntl, {999, kGetfl}).err == d::EBADF_);

  // A wakeup nobody has to wait for: the counter is empty by the time the queue drains it.
  // Through a dup the guest can still make it blocking (0.3.1 does not track kqueue dups).
  const int copy = static_cast<int>(call(B_fcntl, {uint64_t(q), 0, 0}).v0);
  assert(copy >= 0 && copy != q);
  timespec now{};
  auto kevent = [&](Event* change, Event* out) {
    return call(B_kevent, {uint64_t(q), addr(change), change ? 1u : 0u, addr(out), out ? 1u : 0u, addr(&now)});
  };
  Event add{7, -10 /*EVFILT_USER*/, 0x21 /*EV_ADD | EV_CLEAR*/, 0, 0, 5}, trigger = add, got{};
  trigger.flags = 0;
  trigger.fflags = 0x01000000;  // NOTE_TRIGGER
  assert(!kevent(&add, nullptr).err);
  kevent::prepare_poll_fd(q);
  for (int round = 0; round < 100; ++round) {
    const bool blocking = round & 1, drained = round & 2;
    call(B_fcntl, {uint64_t(blocking ? copy : q), kSetfl, 0});
    assert(!readable(q, 0));
    assert(!kevent(&trigger, nullptr).err);
    assert(readable(q, 0));
    uint64_t count;
    if (drained) assert(read(copy, &count, sizeof count) == sizeof count && count == 1);
    got = {};
    assert(kevent(nullptr, &got).v0 == 1 && got.ident == 7 && got.udata == 5);
    assert(!readable(q, 0) && kevent(nullptr, &got).v0 == 0);
  }
  assert(!host_nonblocking());  // so the rounds above did meet a blocking counter

  // A queue in the slot of a closed one starts afresh, and a reused number is no queue.
  assert(call(B_fcntl, {uint64_t(q), kSetfl, d::O_APPEND_}).err == d::ENOTTY_);
  assert(!call(B_close, {uint64_t(copy)}).err && !call(B_close, {uint64_t(q)}).err);
  assert(dup2(p[1], q) == q && !call(B_fcntl, {uint64_t(q), kSetfl, d::O_NONBLOCK_}).err);
  close(q);
  const int again = static_cast<int>(call(B_kqueue, {}).v0);
  assert(getfl(again).v0 == d::O_RDWR_);
}

// ---- V30_WORKQ_RETIRE -----------------------------------------------------------

namespace idroid::threads {

struct Up { uint64_t port, flags, ident; };
static int ups[2];

// Guest code: no host thread pointer. Reports its upcall and ends the host thread; the
// test then lets that worker exit or park from a thread of its own.
__attribute__((no_sanitize("address", "undefined"), optimize("no-stack-protector")))
[[noreturn]] static void upcall(uint64_t, uint64_t port, uint64_t, const uint64_t* list, uint64_t flags, uint64_t n) {
  volatile uint64_t up[3] = {port, flags, n ? list[0] : 0};
  register long x0 asm("x0") = ups[1];
  register volatile uint64_t* x1 asm("x1") = up;
  register long x2 asm("x2") = sizeof up;
  register long x8 asm("x8") = SYS_write;
  asm volatile("svc #0" : "+r"(x0) : "r"(x1), "r"(x2), "r"(x8) : "memory");
  x8 = SYS_exit;
  asm volatile("svc #0" : : "r"(x0), "r"(x8));
  __builtin_unreachable();
}

static bool next_up(Up* up, int ms = 10000) {
  return readable(ups[0], ms) && read(ups[0], up, sizeof *up) == sizeof *up;
}

// As a guest thread ends: from the trap's signal, on the kernel's stack for the thread.
static void* exit_main(void* port) {
  thread_prepare()->thread_port = static_cast<uint32_t>(reinterpret_cast<uintptr_t>(port));
  raise(SIGUSR1);
  abort();
}

static void exit_trap(int) {
  trap::Ctx c{nullptr, current_thread()};
  const uint64_t a[4] = {0, 0, c.th->thread_port, 0};
  bsdthread_terminate(c, a);
}

static void retire(const std::vector<Up>& workers) {
  pthread_t ts[32];
  for (size_t done = 0; done < workers.size();) {
    const size_t n = std::min(std::size(ts), workers.size() - done);
    for (size_t i = 0; i < n; ++i)
      assert(!pthread_create(&ts[i], nullptr, exit_main, reinterpret_cast<void*>(workers[done + i].port)));
    for (size_t i = 0; i < n; ++i) assert(!pthread_join(ts[i], nullptr));
    done += n;
  }
}

static void request(uint32_t n, uint64_t priority) {
  trap::Ctx c{};
  const uint64_t a[4] = {0x20 /*QUEUE_REQTHREADS*/, 0, n, priority};
  assert(!workq_kernreturn(c, a).err);
}

static void expect(int workers, int constrained, int pending) {
  Hold h(g_wq_lock);
  assert(g_nworkers == workers && g_constrained == constrained && g_npending == pending);
}

static void start() {
  boot();
  assert(!pipe(ups));
  g_reg = {0, reinterpret_cast<uint64_t>(upcall), 16384, 16, 8};
  struct sigaction sa{};
  sa.sa_handler = exit_trap;
  sa.sa_flags = SA_ONSTACK;
  assert(!sigaction(SIGUSR1, &sa, nullptr));
}

static void test_accounting() {
  auto add = [](uint32_t port, bool constrained) {
    auto* w = new Worker{};
    w->port = port;
    w->constrained = constrained;
    if (constrained) ++g_constrained;
    return g_workers[g_nworkers++] = w;
  };
  Worker* manager = add(3, false);
  manager->is_manager = true;
  g_manager_busy = true;
  add(4, false)->serving_wl = ~0ull;  // a workloop's id, not the mark of the manager
  assert(!unlink_worker(0) && !unlink_worker(5));
  assert(unlink_worker(4) && g_manager_busy && !g_workers[1]);
  for (int i = 0; i < 2 * kMaxWorkers; ++i) {
    add(6, true);
    assert(unlink_worker(6) && !unlink_worker(6));
    assert(!g_constrained && g_nworkers == 1 && g_workers[0] == manager);
  }
  g_constrained = max_constrained_workers();
  for (uint32_t flags : {1u, kFlagManager, 2u}) g_pending[g_npending++] = Request{flags};
  Request next{};
  assert(take_pending(next) && next.upcall_flags == kFlagManager);
  assert(!take_pending(next));
  --g_constrained;
  assert(take_pending(next) && next.upcall_flags == 1);
  assert(take_pending(next) && next.upcall_flags == 2 && !take_pending(next));
  assert(unlink_worker(3) && !g_manager_busy && !g_nworkers);
}

constexpr int kCycles = 3;  // the stubs stay in the kernel's table of 1024 live threads
static void test_churn() {
  start();
  const int limit = max_constrained_workers();
  std::vector<Up> running(limit);
  Up extra;
  int served = 0;
  for (int cycle = 0; cycle < kCycles; ++cycle) {
    request(4 * limit, 0);
    for (int round = 4; round--;) {
      for (Up& up : running) assert(next_up(&up));
      served += limit;
      expect(limit, limit, round * limit);
      if (!cycle) assert(!next_up(&extra, 30));  // no more than may run
      retire(running);
    }
    expect(0, 0, 0);
  }
  // Every thread slot in use: a request past the last waits for one to be given back.
  constexpr int kWaiting = 20;
  request(kMaxThreads + kWaiting, 0x80000000 /*OVERCOMMIT*/);
  running.resize(kMaxThreads);
  for (Up& up : running) assert(next_up(&up));
  expect(kMaxThreads, 0, kWaiting);
  assert(!next_up(&extra, 30));
  retire({running.begin(), running.begin() + kWaiting});
  running.erase(running.begin(), running.begin() + kWaiting);
  for (int i = 0; i < kWaiting; ++i) {
    assert(next_up(&extra));
    running.push_back(extra);
  }
  expect(kMaxThreads, 0, 0);
  retire(running);
  expect(0, 0, 0);
  printf("  %d constrained and %d overcommit upcalls\n", served, kMaxThreads + kWaiting);
}

static void post(uint64_t ident) {
  struct { uint64_t id; int16_t filter; uint16_t flags; int32_t qos; uint64_t udata; uint32_t fflags, xflags; uint64_t data, ext[4]; }
      ev{ident, -10, 0x11 /*ADD | ONESHOT*/, 0x02000000 /*EVENT_MANAGER*/, 0, 0x01000000, 0, 0, {}};
  kevent::workq_apply(addr(&ev), 1);
}

struct Parked { uint64_t port; ucontext_t uc; };
static void* park_main(void* arg) {
  auto* p = static_cast<Parked*>(arg);
  ThreadHost* th = thread_prepare();
  th->thread_port = static_cast<uint32_t>(p->port);
  trap::Ctx c{&p->uc, th};
  const uint64_t a[4] = {0x004 /*THREAD_RETURN*/};
  workq_kernreturn(c, a);
  return nullptr;
}

static void test_manager() {
  start();
  Up up;
  post(1);
  assert(next_up(&up) && up.ident == 1 && (up.flags & kFlagManager));
  for (uint64_t ident = 2; ident < 40; ++ident) {
    post(ident);
    if (ident < 4) assert(!next_up(&up, 30));  // one manager at a time
    if (ident % 2) {
      retire({up});
    } else {
      // A manager that comes back as a plain worker gives the role up before it sleeps.
      auto* p = new Parked{up.port, {}};
      pthread_t t;
      assert(!pthread_create(&t, nullptr, park_main, p));
      Up manager;
      assert(next_up(&manager) && manager.ident == ident && (manager.flags & kFlagManager));
      // The parked one takes ordinary work, and does not come back as the manager.
      while (true) {
        Hold h(g_wq_lock);
        if (g_idle) break;
      }
      request(1, 0);
      assert(!pthread_join(t, nullptr));
      const auto& m = p->uc.uc_mcontext;
      assert(m.pc == g_reg.wqthread && m.regs[1] == p->port);
      assert((m.regs[4] & 0x00020000 /*REUSE*/) && !(m.regs[4] & (kFlagManager | kFlagKevent)));
      expect(2, 1, 0);
      retire({{p->port, 0, 0}});
      assert(g_manager_busy);
      up = manager;
      delete p;
      continue;
    }
    assert(next_up(&up) && up.ident == ident && (up.flags & kFlagManager));
  }
  retire({up});
  expect(0, 0, 0);
  assert(!g_manager_busy);
}

}  // namespace idroid::threads

// The name can belong to another thread once its port is gone: the worker must be off the
// list by then.
static std::atomic<int> destroyed{0};
void idroid::ipc::checked_destroy(uint32_t port) {
  assert(!threads::worker_of(port));
  ++destroyed;
  kobject_destroy(port);
}

// ---- V30_PTHREAD_OFFSETS --------------------------------------------------------

static void test_pthread_offsets() {
  boot();
  // libpthread's struct _pthread_registration_data (packed)
  struct [[gnu::packed]] Data {
    uint64_t version, dispatch_queue_offset, main_qos;
    uint32_t tsd_offset, return_to_kernel_offset, mach_thread_self_offset;
    uint64_t stack_addr_hint;
    uint32_t mutex_default_policy, joinable_offset_bits, wq_quantum_expiry_offset;
  };
  static_assert(offsetof(Data, stack_addr_hint) == 36 && offsetof(Data, mutex_default_policy) == 44);
  static_assert(sizeof(Data) == 56);
  Data data;
  memset(&data, 0xa5, sizeof data);
  data.tsd_offset = 224;
  data.mach_thread_self_offset = 24;
  Data want = data;
  want.main_qos = 0x8ff;
  want.stack_addr_hint = 0x16f000000;
  want.mutex_default_policy = 0;  // first-fit; 1 is fair-share
  assert(!call(B_bsdthread_register, {0x1000, 0x2000, 0x4000, addr(&data), sizeof data}).err);
  assert(!memcmp(&data, &want, sizeof data));
  assert(threads::g_reg.tsd_offset == 224 && threads::g_reg.mach_thread_self_offset == 24);
  memset(&data, 0xa5, sizeof data);
  want = data;
  assert(!call(B_bsdthread_register, {0x1000, 0x2000, 0x4000, addr(&data), 48}).err);
  assert(!memcmp(&data, &want, sizeof data));  // too small for the fields: left alone
}

// ---- V30_GETATTR_FAST -----------------------------------------------------------

static std::string watched;
static int lookups;
extern "C" int __real_stat(const char*, struct stat*);
extern "C" int __real_lstat(const char*, struct stat*);
extern "C" int __wrap_stat(const char* name, struct stat* st) {
  lookups += watched == name;
  return __real_stat(name, st);
}
extern "C" int __wrap_lstat(const char* name, struct stat* st) {
  lookups += watched == name;
  return __real_lstat(name, st);
}

static void test_getattrlist() {
  boot();
  char dir[] = "/tmp/v30-root-XXXXXX";
  assert(mkdtemp(dir));
  path::set_root(dir);
  const std::string root = dir;
  assert(!mkdir((root + "/App").c_str(), 0755) && !mkdir((root + "/App/icons").c_str(), 0755));
  const int file = open((root + "/App/icons/a.png").c_str(), O_CREAT | O_RDWR, 0644);
  assert(file >= 0 && write(file, "0123456789", 10) == 10);
  assert(!symlink("icons/a.png", (root + "/App/link").c_str()));
  assert(!symlink("/App/icons", (root + "/App/dir").c_str()));
  assert(!symlink("gone", (root + "/App/dangling").c_str()));
  // The walk sees this one, the answer has to be about the host's device.
  assert(!mkdir((root + "/dev").c_str(), 0755) && !close(creat((root + "/dev/null").c_str(), 0644)));

  constexpr uint64_t kNoFollow = 1, kNoFollowAny = 0x800;
  struct [[gnu::packed]] { uint32_t length, type; uint64_t inode, parent; uint32_t mode; uint64_t size; } out;
  struct { uint16_t count, reserved; uint32_t common, vol, dir, file, fork; } want{5, 0, 0, 0, 0, 0, 0};
  auto get = [&](const char* guest, const char* host, uint64_t options, bool parent = false) {
    want.common = 0x8 /*OBJTYPE*/ | 0x2000000 /*FILEID*/ | 0x20000 /*ACCESSMASK*/ | (parent ? 0x4000000 : 0);
    want.file = 0x2 /*TOTALSIZE*/;
    watched = root + host;
    lookups = 0;
    memset(&out, 0, sizeof out);
    return call(B_getattrlist, {addr(guest), addr(&want), addr(&out), sizeof out, options}).err;
  };
  auto check = [&](const char* host, bool link = false) {
    struct stat st;
    assert(!(link ? __real_lstat : __real_stat)((root + host).c_str(), &st));
    // Bits pack in order: OBJTYPE, ACCESSMASK, FILEID, then the file's size.
    uint8_t* p = reinterpret_cast<uint8_t*>(&out) + 4;
    uint32_t type, mode;
    uint64_t inode, size = 0;
    memcpy(&type, p, 4);
    memcpy(&mode, p + 4, 4);
    memcpy(&inode, p + 8, 8);
    if (!S_ISDIR(st.st_mode)) memcpy(&size, p + 16, 8);
    assert(type == (S_ISDIR(st.st_mode) ? 2u : S_ISLNK(st.st_mode) ? 5u : 1u));
    assert(inode == st.st_ino && (mode & S_IFMT) == (st.st_mode & S_IFMT));
    assert(S_ISDIR(st.st_mode) || size == static_cast<uint64_t>(st.st_size));
  };
  // The walk's own look at the last component is the only one.
  assert(!get("/App/icons/a.png", "/App/icons/a.png", 0) && lookups == 1);
  check("/App/icons/a.png");
  assert(!get("/App/icons", "/App/icons", 0) && lookups == 1);
  check("/App/icons");
  assert(!get("/App/dir/", "/App/icons", kNoFollow) && lookups == 1);  // a slash follows the link
  check("/App/icons");
  assert(!get("/App/link", "/App/icons/a.png", 0) && lookups == 1);
  check("/App/icons/a.png");
  assert(!get("/App/icons/a.png", "/App/icons/a.png", kNoFollowAny) && lookups == 1);
  // Not followed: the link itself.
  assert(!get("/App/link", "/App/link", kNoFollow) && lookups == 1);
  check("/App/link", true);
  // Nothing to reuse: after "." or "..", at the root, and below /dev, which is the host's.
  assert(!get("/App/icons/..", "/App", 0));
  check("/App");
  assert(!get("/App/icons/.", "/App/icons", 0));
  check("/App/icons");
  assert(!get("/dev/null", "/dev/null", 0));
  uint32_t type;
  memcpy(&type, reinterpret_cast<uint8_t*>(&out) + 4, 4);
  assert(type == 4);  // VCHR
  // Errors keep their numbers.
  assert(get("/App/icons/none", "/App/icons/none", 0) == d::ENOENT_);
  assert(get("/App/dangling", "/App/gone", 0) == d::ENOENT_);
  assert(get("/App/icons/a.png/", "/App/icons/a.png", 0) == d::ENOTDIR_ && lookups == 1);
  assert(get("/App/dir/a.png", "/App/icons/a.png", kNoFollowAny) == d::ELOOP_);
  // The parent's id comes from the walk to the parent.
  assert(!get("/App/icons/a.png", "/App/icons", 0, true));
  struct stat st;
  assert(!__real_stat((root + "/App/icons").c_str(), &st));
  uint64_t parent;
  memcpy(&parent, reinterpret_cast<uint8_t*>(&out) + 4 + 4 + 4 + 8, 8);
  assert(parent == st.st_ino && lookups == 2);  // once on the way to the file, once as the parent
  // Relative to a directory's descriptor, and by descriptor.
  const int at = open((root + "/App").c_str(), O_RDONLY | O_DIRECTORY);
  want.common &= ~0x4000000u;
  watched = root + "/App/icons/a.png";
  lookups = 0;
  assert(!call(B_getattrlistat, {uint64_t(at), addr("icons/a.png"), addr(&want), addr(&out), sizeof out, 0}).err);
  assert(lookups == 1);
  check("/App/icons/a.png");
  assert(!unlink((root + "/App/icons/a.png").c_str()));
  assert(get("/App/icons/a.png", "/App/icons/a.png", 0) == d::ENOENT_);  // kept for one call only
  std::string clean = "rm -rf " + root;
  assert(!system(clean.c_str()));
}

// ---- V30_IPC_HDR_FAST -----------------------------------------------------------

// With `heap` the arena is malloc's, where the sanitizer sees each message by itself.
static bool heap;
static std::atomic<long> live{0};
extern "C" void* real_alloc(size_t) asm("__real__ZN6idroid3shm5allocEm");
extern "C" void real_free(void*) asm("__real__ZN6idroid3shm4freeEPv");
extern "C" void* wrap_alloc(size_t) asm("__wrap__ZN6idroid3shm5allocEm");
extern "C" void wrap_free(void*) asm("__wrap__ZN6idroid3shm4freeEPv");
void* wrap_alloc(size_t n) {
  live += heap;
  return heap ? calloc(1, n) : real_alloc(n);
}
void wrap_free(void* p) {
  live -= heap && p;
  heap ? free(p) : real_free(p);
}

namespace idroid::ipc {

static uint32_t word(const uint8_t* p) {
  uint32_t value;
  memcpy(&value, p, sizeof value);
  return value;
}

static uint64_t depth() { return g->header_cache.load() >> 48; }
// Every node once, as many as the count says, none with storage of its own.
static uint64_t check_cache() {
  std::vector<Msg*> seen;
  for (Msg* m = reinterpret_cast<Msg*>(g->header_cache.load() & kHeaderPtr); m; m = m->next) {
    assert(!m->body && !m->descs && seen.size() < kHeaderCacheMax);
    seen.push_back(m);
  }
  assert(seen.size() == depth());
  std::sort(seen.begin(), seen.end());
  assert(std::adjacent_find(seen.begin(), seen.end()) == seen.end());
  return seen.size();
}

static uint32_t rnd(uint32_t* s) { return *s = *s * 1664525 + 1013904223, *s >> 8; }

static void test_fifo() {
  shm::init();
  init(77);
  proc::init_first(1);
  const uint32_t name = port_allocate(1), dest = entry(name)->port, reply = port_allocate(1);
  uint8_t in[512]{}, out[600];
  uint32_t size, seed = 1, sent = 0, got = 0, headers = 0;
  uint64_t deepest = 0;
  Msg* m;
  const long before = live;
  std::deque<std::pair<uint32_t, uint32_t>> queue;  // length and reply port of what is queued
  auto send = [&](uint32_t len, uint32_t local) {
    if (len > 24) memset(in + 24, static_cast<uint8_t>(sent), len - 24);
    IpcHold h;
    assert(!copyin_msg(in, len, local ? 21 << 8 /*MAKE_SEND_ONCE*/ : 0, local, sent, &m));
    assert(m->body_len == len - 24 && !m->next && !m->dest_held && !m->io_notifier && !m->ndesc);
    assert(!m->reply_port == !local);
    ++g->ports[dest].srights;
    hold_dest(m, dest, R_SEND);
    enqueue(dest, m);
    queue.emplace_back(len, local);
    ++sent;
    headers += len == 24;
  };
  auto receive = [&] {
    memset(out, 0xff, sizeof out);
    assert(!receive_into(name, 0, addr(out), sizeof out, &size));
    const auto [len, local] = queue.front();
    queue.pop_front();
    assert(size == len && word(out + 20) == got && word(out + 4) == len && word(out + 12) == name);
    assert(!word(out + 8) == !local);  // no reply right left from the message this was before
    for (uint32_t i = 24; i < len; ++i) assert(out[i] == static_cast<uint8_t>(got));
    assert(word(out + len + 4) == 8 && out[len + 8] == 0xff);
    if (local) {
      // Dropped unused: a bare header of the kernel's own (MACH_NOTIFY_SEND_ONCE).
      assert(!port_deallocate(word(out + 8)));
      assert(!receive_into(reply, 0, addr(out), sizeof out, &size) && size == 24 && word(out + 20) == 71);
    }
    ++got;
  };
  while (headers < 100000) {
    // Wakeups come one by one; now and then a burst outgrows the cache.
    const uint32_t burst = rnd(&seed) % 64 ? 1 + rnd(&seed) % 8 : 700;
    for (uint32_t i = 0; i < burst; ++i) {
      const uint32_t kind = rnd(&seed) % 16;
      send(kind ? 24 : 28 + 4 * (rnd(&seed) % 100), kind == 1 ? reply : 0);
      if (queue.size() > 600 || (kind == 2 && queue.size() > 1)) receive();
    }
    while (!queue.empty()) receive();
    deepest = std::max(deepest, depth());
    if (burst == 700) check_cache();
  }
  assert(got == sent && !g->ports[dest].count && !g->ports[dest].srights);
  assert(deepest == kHeaderCacheMax && check_cache() == kHeaderCacheMax);

  // What fails or has storage of its own leaves the cache whole.
  assert(copyin_msg(in, 20, 0, 0, 1, &m) == MACH_SEND_INVALID_DATA && check_cache() == kHeaderCacheMax);
  assert(copyin_msg(in, 24, 0, 0xdeadbeef, 1, &m) == MACH_SEND_INVALID_RIGHT);
  assert(check_cache() == kHeaderCacheMax - 1);
  memset(in + 24, 0, 4);
  assert(!copyin_msg(in, 28, 0x80000000u, 0, 1, &m) && m->descs && !m->body);  // complex, no descriptors
  destroy_msg(m);
  assert(!copyin_msg(in, 28, 0, 0, 1, &m) && m->body == inline_body(m));
  destroy_msg(m);
  assert(check_cache() == kHeaderCacheMax - 1);
  assert(!copyin_msg(in, 24, 0, 0, 1, &m));
  destroy_msg(m);
  assert(check_cache() == kHeaderCacheMax - 1);
  // A port that dies with messages queued gives them all back.
  for (int i = 0; i < 300; ++i) {
    IpcHold h;
    assert(!copyin_msg(in, 24, 0, 0, 1, &m));
    m->dest_right = R_SEND_ONCE;
    enqueue(dest, m);
  }
  assert(!depth());
  {
    IpcHold h;
    kill_port(dest);
  }
  assert(check_cache() == kHeaderCacheMax);
  if (heap) assert(live - before <= static_cast<long>(kHeaderCacheMax) + 8);  // the ports' own lists
  printf("  %u header-only of %u messages in order, cache full at %llu\n", headers, sent,
         static_cast<unsigned long long>(deepest));
}

// Takes messages with the tables locked and gives them back without, as a send and a receive
// do. A message must stay its owner's alone in between.
static void hammer(uint32_t tag, long rounds, uint32_t max) {
  std::vector<Msg*> mine;
  uint32_t seed = tag;
  for (long i = 0; rounds < 0 || i < rounds; ++i) {
    const uint32_t n = 1 + rnd(&seed) % max;
    for (uint32_t k = 0; k < n; ++k) {
      Msg* m;
      {
        shm::Hold h(g->lock);
        m = header_msg();
      }
      assert(!m->next && !m->id && !m->bits && !m->body && !m->descs && !m->sender_pid);
      m->id = tag;
      m->sender_pid = static_cast<int32_t>(k);
      m->next = m;
      mine.push_back(m);
    }
    for (uint32_t k = 0; k < n; ++k) {
      assert(mine[k]->id == tag && mine[k]->sender_pid == static_cast<int32_t>(k) && mine[k]->next == mine[k]);
      free_msg(mine[k]);
    }
    mine.clear();
  }
}

static void test_threads() {
  shm::init();
  init(77);
  const long before = live;
  std::vector<pthread_t> ts(8);
  for (size_t i = 0; i < ts.size(); ++i)
    assert(!pthread_create(&ts[i], nullptr, [](void* tag) -> void* {
      hammer(static_cast<uint32_t>(reinterpret_cast<uintptr_t>(tag)), 4000, 60);
      return nullptr;
    }, reinterpret_cast<void*>(i + 1)));
  for (pthread_t t : ts) assert(!pthread_join(t, nullptr));
  const uint64_t left = check_cache();
  assert(left);
  if (heap) assert(live - before == static_cast<long>(left));  // each one freed once or kept
}

static void test_processes() {
  shm::init();
  init(77);
  proc::init_first(1);
  const uint32_t name = port_allocate(1), dest = entry(name)->port;
  std::vector<pid_t> children;
  for (uint32_t i = 1; i <= 6; ++i) {
    children.push_back(fork());
    if (!children.back()) {
      // Half send to the parent, half fight over the cache with everyone.
      if (i % 2) hammer(i, 5000, 60);
      else
        for (uint32_t id = 0; id < 5000; ++id) {
          uint8_t in[24]{};
          Msg* m;
          IpcHold h;
          assert(!copyin_msg(in, 24, 0, 0, i << 16 | id, &m));
          m->dest_right = R_SEND_ONCE;
          enqueue(dest, m);
        }
      _exit(0);
    }
  }
  uint32_t next[7]{}, size;
  uint8_t out[64];
  for (int n = 0; n < 15000; ++n) {
    while (uint64_t r = receive_into(name, 0, addr(out), sizeof out, &size)) {
      assert(r == MACH_RCV_TIMED_OUT);  // it does not wait
      sched_yield();
    }
    assert(size == 24);
    const uint32_t id = word(out + 20);
    assert((id & 0xffff) == next[id >> 16]++);  // each sender's in its order
  }
  int status;
  for (pid_t p : children) assert(waitpid(p, &status, 0) == p && !status);
  check_cache();
  // launchd kills processes anywhere, also between two steps of a push or a pop.
  uint32_t seed = 5;
  for (int i = 0; i < 40; ++i) {
    const pid_t p = fork();
    if (!p) hammer(9, -1, 60);
    usleep(500 + rnd(&seed) % 4000);
    hammer(10, 20, 60);
    assert(!kill(p, SIGKILL) && waitpid(p, &status, 0) == p && WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL);
    hammer(11, 20, 60);
    check_cache();
  }
}

static double ns_per(long n, void (*step)()) {
  double best = 1e9;
  for (int run = 0; run < 7; ++run) {
    timespec a, b;
    clock_gettime(CLOCK_MONOTONIC, &a);
    for (long i = 0; i < n; ++i) step();
    clock_gettime(CLOCK_MONOTONIC, &b);
    best = std::min(best, (static_cast<double>(b.tv_sec - a.tv_sec) * 1e9 + static_cast<double>(b.tv_nsec - a.tv_nsec)) / static_cast<double>(n));
  }
  return best;
}

static void bench() {
  shm::init();
  init(77);
  const double general = ns_per(1000000, [] {
    Msg* m = shm::make<Msg>();
    asm volatile("" : : "r"(m) : "memory");
    shm::free(m);
  });
  const double cached = ns_per(1000000, [] {
    Msg* m = header_msg();
    asm volatile("" : : "r"(m) : "memory");
    free_msg(m);
  });
  printf("  one message taken and given back: %.1f ns from the arena, %.1f ns from the cache\n", general, cached);
}

}  // namespace idroid::ipc

// ---- V30_SWAP_DIAG --------------------------------------------------------------

struct Fake { int ms; bool reached; bool fused = true; };
static Fake fake;
static std::atomic<int> waits{0}, asks{0}, presents{0};
static bool on_glass = true;
extern "C" bool fake_wait(uint64_t, uint64_t, uint32_t, uint64_t*) asm("__wrap__ZN6idroid3gpu10event_waitEmmjPm");
extern "C" void fake_signal(uint64_t, uint64_t) asm("__wrap__ZN6idroid3gpu12event_signalEmm");
extern "C" bool fake_present(uint32_t, bool*, uint64_t, uint64_t) asm("__wrap__ZN6idroid3gpu15present_surfaceEjPbmm");
extern "C" bool fake_fused(uint32_t, uint64_t, uint64_t, uint64_t, uint64_t, uint32_t, uint64_t, uint64_t, bool*,
                           bool*, bool*, bool*)
    asm("__wrap__ZN6idroid3gpu21present_surface_fusedEjmmmmjmmPbS1_S1_S1_");
bool fake_wait(uint64_t name, uint64_t value, uint32_t ms, uint64_t* now) {
  if (now) {
    assert(name == 11 && !value && !ms);
    *now = 41;
    ++asks;
    return true;
  }
  assert(name == 11 && value == 42 && ms == 1000);
  usleep(static_cast<useconds_t>(fake.ms) * 1000);
  ++waits;
  return fake.reached;
}
void fake_signal(uint64_t, uint64_t) {}
bool fake_present(uint32_t, bool* copied, uint64_t, uint64_t) {
  if (copied) *copied = true;
  ++presents;
  return on_glass;
}
bool fake_fused(uint32_t surface, uint64_t, uint64_t, uint64_t, uint64_t, uint32_t, uint64_t, uint64_t, bool* on_host,
                bool* copied, bool* signaled, bool* wait_ok) {
  if (!fake.fused) return false;  // a host without the fused call
  assert(surface == 9);
  usleep(static_cast<useconds_t>(fake.ms) * 1000);
  *on_host = on_glass;
  *copied = *signaled = true;
  *wait_ok = fake.reached;
  ++presents;
  return true;
}

namespace idroid::iokit {

static void test_swap_verdict() {
  constexpr uint64_t kMs = 1'000'000;
  auto is = [](const char* got, const char* want) { return want ? got && !strcmp(got, want) : !got; };
  assert(is(swap_wait_verdict(0, true), nullptr) && is(swap_wait_verdict(0, false), nullptr));
  assert(is(swap_wait_verdict(50 * kMs, true), nullptr) && is(swap_wait_verdict(50 * kMs, false), nullptr));
  assert(is(swap_wait_verdict(50 * kMs + 1, true), "reached"));
  assert(is(swap_wait_verdict(50 * kMs + 1, false), "failed"));
  assert(is(swap_wait_verdict(950 * kMs - 1, false), "failed"));
  assert(is(swap_wait_verdict(950 * kMs, false), "TIMED OUT") && is(swap_wait_verdict(1000 * kMs, false), "TIMED OUT"));
  assert(is(swap_wait_verdict(1200 * kMs, true), "reached"));
}

static void test_swap_log() {
  boot();
  FILE* log = tmpfile();
  assert(log && dup2(fileno(log), kLogFd) == kLogFd);
  g_front.id = 9;
  pthread_t t;
  assert(!pthread_create(&t, nullptr, show_swaps, nullptr));
  uint32_t id = 100;
  auto swap = [&](int n, bool with_wait = true) {
    const int before = presents + waits;
    std::unique_lock<std::mutex> hold(g_swaps_lock);
    for (int i = 0; i < n; ++i) {
      Swap s;
      s.id = ++id;
      s.surface = 9;
      if (with_wait) s.waits = {{11, 42}};
      g_swaps.push_back(std::move(s));
    }
    hold.unlock();
    g_swaps_changed.notify_one();
    while (presents + waits < before + (n > 1 || !fake.fused ? 2 : 1)) usleep(1000);
  };
  auto logged = [&](const char* want) {
    // The line comes after the call it is about.
    struct stat st{};
    if (!want) usleep(20000);
    for (int i = 0; want && !st.st_size && i < 500; ++i) assert(!usleep(10000) && !fstat(fileno(log), &st));
    char text[4096];
    const ssize_t n = pread(fileno(log), text, sizeof text - 1, 0);
    assert(n >= 0 && !ftruncate(fileno(log), 0) && lseek(fileno(log), 0, SEEK_SET) == 0);
    text[n] = 0;
    int lines = 0;
    for (const char* p = text; (p = strstr(p, "v30 swap-wait")); ++p) ++lines;
    if (!want) return !lines;
    char exact[64];
    snprintf(exact, sizeof exact, "swap %u surface 9 %s", id, want);
    return lines == 1 && strstr(text, exact) && strstr(text, "ms: event 11 at 41, needs 42");
  };
  g_log_mask = static_cast<uint32_t>(Log::kFrames);
  fake = {0, true};
  swap(1);
  assert(logged(nullptr) && !asks);  // the ordinary frame costs no call and no line
  fake = {80, true};
  swap(1);
  assert(logged("fused wait reached after "));
  swap(1, false);
  assert(logged(nullptr));  // a slow present is not a wait
  fake = {1000, false};
  swap(1);
  assert(logged("fused wait TIMED OUT after 1"));
  fake = {80, true, false};
  swap(1);
  assert(logged("separate wait reached after "));
  fake = {0, true, false};
  swap(1);
  assert(logged(nullptr));
  // One of two swaps in a hidden display's queue is passed over, its wait is not.
  on_glass = false;
  for (int tries = 0;; ++tries) {
    fake = {0, true};
    swap(1);
    assert(logged(nullptr));
    fake = {70, true};
    swap(2);
    usleep(20000);
    char text[4096]{};
    assert(pread(fileno(log), text, sizeof text - 1, 0) > 0 && strstr(text, "fused wait reached after "));
    assert(!ftruncate(fileno(log), 0) && lseek(fileno(log), 0, SEEK_SET) == 0);
    if (strstr(text, "superseded wait reached after ")) break;
    assert(tries < 20);  // only within 100 ms of the last frame: a busy machine may miss it
  }
  g_log_mask = 0;
  const int asked = asks;
  fake = {80, true};
  swap(1);
  assert(logged(nullptr) && asks == asked);
}

}  // namespace idroid::iokit

int main(int argc, char** argv) {
  const std::string mode = argc > 1 ? argv[1] : "";
  if (mode == "bench") {
    test("header-only Mach message microbenchmark", ipc::bench);
    return 0;
  }
  heap = mode == "heap";
  if (!heap) only = mode.c_str();
  test("header-only Mach messages: 100000 in FIFO order, bursts, overflow, errors, dying port", ipc::test_fifo);
  test("header message cache: 8 threads, exclusive ownership, bounded", ipc::test_threads);
  if (heap) return 0;  // the rest shares memory between processes or allocates nothing
  test("header message cache: 6 processes, 40 killed at work", ipc::test_processes);
  test("kqueue flags: guest view, nonblocking counter, drained or blocking dup", test_kqueue_flags);
  test("workqueue retirement: slots, grants, manager, pending order", threads::test_accounting);
  test("workqueue churn: admission, reused slots, full pool", [] {
    threads::test_churn();
    assert(destroyed == threads::kCycles * 4 * threads::max_constrained_workers() + threads::kMaxThreads + 20);
  });
  test("workqueue event manager: exit and plain return hand the role on", threads::test_manager);
  test("pthread registration: packed offsets", test_pthread_offsets);
  test("getattrlist: one lookup, same answers and errors", test_getattrlist);
  test("swap wait verdicts: 50 ms and 1000 ms", iokit::test_swap_verdict);
  test("swap wait log: fused, separate, superseded, quiet when fast or off", iokit::test_swap_log);
  printf("ALL %d V30 IKERNEL TESTS PASSED\n", tests);
}
#endif
