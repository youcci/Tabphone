// SPDX-License-Identifier: GPL-3.0-or-later
// IKERNEL_TESTS=1 ./build-ikernel-v31.sh
// Native ARM64 Linux unit tests for all 7 Tabphone v31 ikernel features:
//   Default mode:
//     1. V31_WL_KNOTE_REREG      (workloop SYNC_WAIT re-registration on steal/detach & reclaim)
//     2. V31_VOUCHER_CANON       (canonical per-persona voucher ports & extract_attr_recipe trap)
//     3. V31_IOKIT_BINPARSER_OFF (offset-indexed OSSerializeBinary parser + nested/cyclic refs)
//     4. V31_LEAN_SERVICES       (virtual disabled.plist overlay, dedup, Tier 1 vs 2, passthrough)
//   -DV31_TEST_PROC mode (linked with -Wl,--wrap=clock_gettime):
//     5. V31_CHRONOD_WIDGET_DEBUG (shown_as_debugged + PROC_PIDT_SHORTBSDINFO + KERN_PROC_PID)
//     6. V31_JETSAM              (memorystatus_control, DIRTYCONTROL, suspend/resume, idle reap + backoff)
//   -DV31_TEST_GPU mode:
//     7. V31_GPU_LOCK_AUDIT      (lock-free take_connection kAttach/kOpen, end_client batch lock)
#undef NDEBUG
#include <algorithm>
#include <atomic>
#include <cassert>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <string>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <vector>

#if defined(V31_TEST_GPU)
#include "gpu.cpp"
#elif defined(V31_TEST_PROC)
#include "proc.cpp"
#include "gen/trap_names.inc"
#include "vm.h"
#else
#include "ipc.cpp"
#include "iokit.cpp"
#include "kevent.cpp"
#include "gen/trap_names.inc"
#include "path.h"
#include "proc.h"
#include "vm.h"
#endif

namespace idroid {
char g_exe_path[1024];  // replaces main.cpp
}

extern "C" const char* __asan_default_options() { return "use_sigaltstack=0:detect_leaks=0"; }

static int tests;
template <typename F>
static void test(const char* name, F run) {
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

#if defined(V31_TEST_GPU)

static bool readable(int fd, int ms) {
  pollfd p{fd, POLLIN, 0};
  return poll(&p, 1, ms) == 1;
}

namespace idroid::gpu {

static int64_t mono_ms() {
  timespec ts{};
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return static_cast<int64_t>(ts.tv_sec) * 1000 + ts.tv_nsec / 1000000;
}

static void send_reply_fd(int fd, const gpulink::Reply& rp, int pass_fd = -1) {
  iovec iov{const_cast<gpulink::Reply*>(&rp), sizeof rp};
  msghdr msg{};
  msg.msg_iov = &iov;
  msg.msg_iovlen = 1;
  alignas(cmsghdr) char control[CMSG_SPACE(sizeof(int))];
  if (pass_fd >= 0) {
    msg.msg_control = control;
    msg.msg_controllen = sizeof control;
    cmsghdr* cm = CMSG_FIRSTHDR(&msg);
    cm->cmsg_level = SOL_SOCKET;
    cm->cmsg_type = SCM_RIGHTS;
    cm->cmsg_len = CMSG_LEN(sizeof(int));
    memcpy(CMSG_DATA(cm), &pass_fd, sizeof pass_fd);
  }
  assert(sendmsg(fd, &msg, MSG_NOSIGNAL) == static_cast<ssize_t>(sizeof rp));
}

// Host simulator that holds kAttach until `release_attach` is signaled, while counting
// kOpen / kAttach / kMethod requests so the test can verify lock-free concurrency.
struct FakeHostCfg {
  int listener;
  int release_attach_fd;
  int notify_fd;
  bool hold_attach;
};

[[noreturn]] static void run_fake_host(FakeHostCfg cfg) {
  const int reg_fd = static_cast<int>(syscall(SYS_memfd_create, "v31-gpu-reg", 1));
  assert(reg_fd >= 0 && ftruncate(reg_fd, 65536) == 0);
  std::vector<pollfd> fds{{cfg.listener, POLLIN, 0}, {cfg.release_attach_fd, POLLIN, 0}};
  std::vector<int> held_attach;
  std::vector<int> held_wait;
  uint64_t next_client = 100;
  for (;;) {
    assert(poll(fds.data(), fds.size(), -1) > 0);
    if (fds[0].revents & POLLIN) {
      int c = accept(cfg.listener, nullptr, nullptr);
      assert(c >= 0);
      fds.push_back({c, POLLIN, 0});
    }
    if (fds[1].revents & POLLIN) {
      char cmd = 0;
      if (read(cfg.release_attach_fd, &cmd, 1) == 1) {
        if (cmd == 'A') {
          for (int fd : held_attach) {
            gpulink::Reply rp{};
            rp.result = 0;
            send_reply_fd(fd, rp);
          }
          held_attach.clear();
        } else if (cmd == 'W') {
          for (int fd : held_wait) {
            gpulink::Reply rp{};
            rp.result = 0;
            rp.scalars_out = 1;
            rp.out[0] = 7;
            send_reply_fd(fd, rp);
          }
          held_wait.clear();
        }
      }
    }
    for (size_t i = 2; i < fds.size(); ++i) {
      if (!fds[i].revents) continue;
      gpulink::Request rq{};
      const ssize_t n = recv(fds[i].fd, &rq, sizeof rq, 0);
      if (n <= 0) {
        ::close(fds[i].fd);
        fds.erase(fds.begin() + static_cast<long>(i--));
        continue;
      }
      if (rq.op == gpulink::kOpen) {
        assert(write(cfg.notify_fd, "O", 1) == 1);
        usleep(40000);  // stretch kOpen slightly so racing threads hit g_open_cv
        gpulink::Reply rp{};
        rp.result = 0;
        rp.client = ++next_client;
        rp.key = 0x55aa;
        send_reply_fd(fds[i].fd, rp, reg_fd);
      } else if (rq.op == gpulink::kAttach) {
        assert(write(cfg.notify_fd, "A", 1) == 1);
        if (cfg.hold_attach) {
          held_attach.push_back(fds[i].fd);
        } else {
          gpulink::Reply rp{};
          rp.result = 0;
          send_reply_fd(fds[i].fd, rp);
        }
      } else if (rq.op == gpulink::kMethod) {
        assert(write(cfg.notify_fd, "M", 1) == 1);
        if (rq.selector == kRgfxSelWaitCompletions) {
          held_wait.push_back(fds[i].fd);
        } else {
          gpulink::Reply rp{};
          rp.result = 0;
          rp.scalars_out = rq.scalars_out;
          rp.out[0] = 99;
          send_reply_fd(fds[i].fd, rp);
        }
      }
    }
  }
}

static char read_note(int fd, int ms = 5000) {
  char c = 0;
  return readable(fd, ms) && read(fd, &c, 1) == 1 ? c : 0;
}

static void test_gpu_lock_audit_concurrent_open() {
  rlimit was, now;
  assert(fileport::raise_open_files(was, now));
  g_host = "@tabphone-v31-open-" + std::to_string(getpid());
  sockaddr_un addr{};
  addr.sun_family = AF_UNIX;
  memcpy(addr.sun_path + 1, g_host.data() + 1, g_host.size() - 1);
  const int listener = socket(AF_UNIX, SOCK_SEQPACKET, 0);
  int rel[2], note[2];
  assert(!bind(listener, reinterpret_cast<sockaddr*>(&addr),
               static_cast<socklen_t>(offsetof(sockaddr_un, sun_path) + g_host.size())));
  assert(!listen(listener, 16) && !pipe(rel) && !pipe(note));
  const pid_t host = fork();
  assert(host >= 0);
  if (!host) run_fake_host({listener, rel[0], note[1], false});
  ::close(listener);
  ::close(rel[0]);
  ::close(note[1]);

  g_present = true;
  assert(open(kRgfxClient) == 0);

  // 4 threads race on the very first take_connection(): host must see exactly 1 kOpen and 3 kAttach.
  struct Arg { int fd; uint32_t gen; };
  Arg args[4]{};
  pthread_t ts[4];
  for (int i = 0; i < 4; ++i) {
    assert(!pthread_create(&ts[i], nullptr, [](void* p) -> void* {
      auto* a = static_cast<Arg*>(p);
      a->fd = take_connection(&a->gen);
      return nullptr;
    }, &args[i]));
  }
  for (int i = 0; i < 4; ++i) assert(!pthread_join(ts[i], nullptr));
  int opens = 0, attaches = 0;
  for (int i = 0; i < 4; ++i) {
    assert(args[i].fd >= 0);
    const char c = read_note(note[0]);
    if (c == 'O') ++opens;
    else if (c == 'A') ++attaches;
    else assert(false);
    give_connection(args[i].fd, args[i].gen, true);
  }
  assert(opens == 1 && attaches == 3);
  assert(g_client.load() == 101);
  close(kRgfxClient);
  kill(host, SIGKILL);
  waitpid(host, nullptr, 0);
}

static void test_gpu_lock_audit_no_lock_across_attach() {
  rlimit was, now;
  assert(fileport::raise_open_files(was, now));
  g_host = "@tabphone-v31-attach-" + std::to_string(getpid());
  sockaddr_un addr{};
  addr.sun_family = AF_UNIX;
  memcpy(addr.sun_path + 1, g_host.data() + 1, g_host.size() - 1);
  const int listener = socket(AF_UNIX, SOCK_SEQPACKET, 0);
  int rel[2], note[2];
  assert(!bind(listener, reinterpret_cast<sockaddr*>(&addr),
               static_cast<socklen_t>(offsetof(sockaddr_un, sun_path) + g_host.size())));
  assert(!listen(listener, 16) && !pipe(rel) && !pipe(note));
  const pid_t host = fork();
  assert(host >= 0);
  if (!host) run_fake_host({listener, rel[0], note[1], true});
  ::close(listener);
  ::close(rel[0]);
  ::close(note[1]);

  g_present = true;
  assert(open(kRgfxClient) == 0);

  // Establish the client with 1 connection, then put it into a held kRgfxSelWaitCompletions.
  pthread_t waiter;
  std::atomic<int32_t> wait_rc{-1};
  assert(!pthread_create(&waiter, nullptr, [](void* p) -> void* {
    auto* rc = static_cast<std::atomic<int32_t>*>(p);
    uint64_t in[1] = {0}, out[1] = {0};
    std::vector<uint8_t> so;
    rc->store(method(kRgfxClient, kRgfxSelWaitCompletions, in, {}, 0, out, so));
    return nullptr;
  }, &wait_rc));
  assert(read_note(note[0]) == 'O');
  assert(read_note(note[0]) == 'M');

  // Thread 2 calls take_connection() while g_idle is empty: host holds its kAttach RPC.
  struct AttachState {
    std::atomic<bool> done{false};
    int fd = -1;
    uint32_t gen = 0;
  } st;
  pthread_t attacher;
  assert(!pthread_create(&attacher, nullptr, [](void* p) -> void* {
    auto* s = static_cast<AttachState*>(p);
    s->fd = take_connection(&s->gen);
    s->done.store(true, std::memory_order_release);
    return nullptr;
  }, &st));
  assert(read_note(note[0]) == 'A');
  assert(!st.done.load(std::memory_order_acquire));

  // While Thread 2 is blocked inside exchange(kAttach), Thread 1's waitCompletions completes
  // and MUST return via give_connection() immediately without waiting on Thread 2!
  const int64_t t0 = mono_ms();
  assert(write(rel[1], "W", 1) == 1);
  assert(!pthread_join(waiter, nullptr));
  const int64_t elapsed = mono_ms() - t0;
  assert(wait_rc.load() == 0);
  assert(elapsed < 100);
  assert(!st.done.load(std::memory_order_acquire));  // kAttach is still blocked on host!

  // Now close the client while kAttach is STILL in flight: close() must not block, and when
  // kAttach later finishes, take_connection() sees generation mismatch and returns -1 cleanly.
  const int64_t t1 = mono_ms();
  close(kRgfxClient);
  assert(mono_ms() - t1 < 100);
  assert(write(rel[1], "A", 1) == 1);
  assert(!pthread_join(attacher, nullptr));
  assert(st.fd == -1);

  kill(host, SIGKILL);
  waitpid(host, nullptr, 0);
}

}  // namespace idroid::gpu

int main() {
  test("GPU lock audit: concurrent kOpen deduplicates to one host open",
       idroid::gpu::test_gpu_lock_audit_concurrent_open);
  test("GPU lock audit: kAttach never holds g_lock; give_connection & close stay non-blocking",
       idroid::gpu::test_gpu_lock_audit_no_lock_across_attach);
  printf("ALL %d V31 GPU LOCK AUDIT TESTS PASSED\n", tests);
}

#elif defined(V31_TEST_PROC)

using namespace idroid;
using namespace idroid::gen;
namespace d = idroid::darwin;

template <typename T>
static uint64_t addr(T* p) { return reinterpret_cast<uint64_t>(p); }

// Wrap clock_gettime so V31_CHRONOD_WIDGET_DEBUG tests can inject exact CPU times.
static std::atomic<bool> g_mock_cpu_clock{false};
static std::atomic<int64_t> g_mock_cpu_sec{0};
extern "C" int __real_clock_gettime(clockid_t clk, struct timespec* tp);
extern "C" int __wrap_clock_gettime(clockid_t clk, struct timespec* tp) {
  if (g_mock_cpu_clock.load(std::memory_order_acquire) &&
      clk != CLOCK_MONOTONIC && clk != CLOCK_REALTIME && clk != CLOCK_BOOTTIME &&
      clk != CLOCK_MONOTONIC_RAW && clk != CLOCK_MONOTONIC_COARSE) {
    tp->tv_sec = static_cast<time_t>(g_mock_cpu_sec.load(std::memory_order_acquire));
    tp->tv_nsec = 500000000L;
    return 0;
  }
  return __real_clock_gettime(clk, tp);
}

static ucontext_t context;
static ThreadHost* host_th;
static trap::Sys bsd_call(int n, std::initializer_list<uint64_t> args) {
  if (!host_th) host_th = thread_prepare();
  uint64_t a[8]{};
  std::copy(args.begin(), args.end(), a);
  trap::Ctx c{&context, host_th};
  return trap::bsd(c, n, a);
}

static void boot_proc() {
  log_init();
  shm::init();
  ipc::init(1);
  proc::init_first(1);
}

static void* alloc_guest_buf(size_t size) {
  for (uint64_t hint = 0x200000000ull; hint < 0x380000000ull; hint += 0x1000000ull) {
    void* p = mmap(reinterpret_cast<void*>(hint), size, PROT_READ | PROT_WRITE,
                   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p != MAP_FAILED && vm::range_in_guest(reinterpret_cast<uint64_t>(p), size)) return p;
    if (p != MAP_FAILED) munmap(p, size);
  }
  assert(false && "could not map guest-range test buffer");
  return nullptr;
}

namespace idroid::proc {

static Proc& add_fake_proc(int slot, int32_t pid, int32_t host_pid, const char* path) {
  Proc& p = g->procs[slot];
  memset(static_cast<void*>(&p), 0, sizeof p);
  p.used = true;
  p.pid = pid;
  p.ppid = 1;
  p.pgid = pid;
  p.sid = 1;
  p.host_pid = host_pid;
  p.task = slot;
  p.cred = {501, 501, 501, 20, 20, 20};
  snprintf(p.path, sizeof p.path, "%s", path);
  set_comm(p, path);
  return p;
}

static void test_chronod_widget_debug() {
  boot_proc();
  g_mock_cpu_clock.store(true, std::memory_order_release);
  add_fake_proc(1, 200, getpid(), "/Applications/Weather.app/PlugIns/WeatherWidget.appex/WeatherWidget");
  add_fake_proc(2, 201, getpid(), "/Applications/Weather.app/Weather");

  // Non-chronod caller never sees P_TRACED even at >= 10 s CPU time.
  snprintf(g->procs[0].path, sizeof g->procs[0].path, "%s", "/usr/libexec/otherd");
  g_mock_cpu_sec.store(25, std::memory_order_release);
  assert(!shown_as_debugged(200));
  assert(!shown_as_debugged(201));

  // Switch caller to chronod.
  snprintf(g->procs[0].path, sizeof g->procs[0].path, "%s",
           "/System/Library/PrivateFrameworks/ChronoCore.framework/Support/chronod");
  assert(!shown_as_debugged(201));  // not an .appex/

  // Under 10 s: not debugged.
  g_mock_cpu_sec.store(9, std::memory_order_release);
  assert(!shown_as_debugged(200));

  uint8_t short_info[64]{};
  auto query_short = [&](int32_t target) -> uint32_t {
    memset(short_info, 0, sizeof short_info);
    auto r = bsd_call(B_proc_info, {2 /*PIDINFO*/, uint64_t(target), 13 /*SHORTBSDINFO*/, 0,
                                    addr(short_info), sizeof short_info});
    assert(!r.err && r.v0 == sizeof short_info);
    uint32_t flags = 0;
    memcpy(&flags, short_info + 32, 4);
    return flags;
  };
  assert(query_short(200) == 0x10u);

  // Guest-range buffer for sysctl KERN_PROC_PID (uses copy_in/copy_out).
  uint8_t* gbuf = static_cast<uint8_t*>(alloc_guest_buf(16384));
  auto query_kinfo_pflag = [&](int32_t target) -> uint32_t {
    int mib[4] = {1 /*CTL_KERN*/, 14 /*KERN_PROC*/, 1 /*KERN_PROC_PID*/, target};
    uint64_t len = 648;
    memcpy(gbuf + 1024, &len, 8);
    memset(gbuf, 0, 648);
    auto r = bsd_call(B_sysctl, {addr(mib), 4, addr(gbuf), addr(gbuf + 1024), 0, 0});
    assert(!r.err);
    memcpy(&len, gbuf + 1024, 8);
    assert(len == 648);
    uint32_t p_flag = 0;
    memcpy(&p_flag, gbuf + 32, 4);
    return p_flag;
  };
  assert(query_kinfo_pflag(200) == 0x4u);

  // At >= 10 s: chronod sees P_TRACED in both PROC_PIDT_SHORTBSDINFO (0x2) and kinfo_proc (0x800).
  g_mock_cpu_sec.store(10, std::memory_order_release);
  assert(shown_as_debugged(200));
  assert(query_short(200) == (0x10u | 0x2u));
  assert(query_kinfo_pflag(200) == (0x4u | 0x800u));
  assert(query_short(201) == 0x10u);
  assert(query_kinfo_pflag(201) == 0x4u);

  munmap(gbuf, 16384);
  g_mock_cpu_clock.store(false, std::memory_order_release);
}

static std::vector<pid_t> g_fake_killed;
static int fake_killer(pid_t pid, int sig) {
  assert(sig == SIGKILL);
  g_fake_killed.push_back(pid);
  return 0;
}

static void test_jetsam_syscalls_and_reclaim() {
  boot_proc();
  memset(g_jetsam_backoff, 0, sizeof g_jetsam_backoff);
  g_jetsam_enabled = true;

  // Verify protected daemon coverage.
  assert(is_protected_daemon("/System/Library/CoreServices/PosterBoard.app/PosterBoard"));
  assert(is_protected_daemon("/Applications/InputUI.app/InputUI"));
  assert(is_protected_daemon("/System/Library/CoreServices/WidgetRenderer_Activities.appex/WidgetRenderer_Activities"));
  assert(is_protected_daemon("/System/Library/PrivateFrameworks/ChronoCore.framework/Support/chronod"));
  assert(is_protected_daemon("/usr/libexec/iconservicesagent"));
  assert(!is_protected_daemon("/usr/libexec/test_idle_daemon"));

  // Populate test processes.
  Proc& ext_ok = add_fake_proc(1, 300, 3000, "/Applications/Demo.app/PlugIns/DemoExt.appex/DemoExt");
  Proc& ext_poster = add_fake_proc(2, 301, 3001, "/System/Library/CoreServices/PosterBoard.app/PlugIns/MercuryPoster.appex/MercuryPoster");
  Proc& ext_coll = add_fake_proc(3, 302, 3002, "/System/Library/CoreServices/PosterBoard.app/PlugIns/CollectionsPoster.appex/CollectionsPoster");
  Proc& ext_widget = add_fake_proc(4, 303, 3003, "/System/Library/CoreServices/WidgetRenderer_Activities.appex/WidgetRenderer_Activities");
  Proc& d_clean = add_fake_proc(5, 304, 3004, "/usr/libexec/test_idle_daemon");
  Proc& d_dirty = add_fake_proc(6, 305, 3005, "/usr/libexec/test_dirty_daemon");
  Proc& d_prot = add_fake_proc(7, 306, 3006, "/usr/libexec/iconservicesagent");
  Proc& app_clean = add_fake_proc(8, 307, 3007, "/Applications/MobileSafari.app/MobileSafari");
  Proc& d_slow = add_fake_proc(9, 308, 3008, "/usr/libexec/test_occasional_daemon");

  // 1. Test B_memorystatus_control band recording (cmd 2 & cmd 6).
  struct { int32_t priority; uint64_t user_data; } prio_prop{3, 0};
  assert(!bsd_call(B_memorystatus_control, {2, 304, 0, addr(&prio_prop), sizeof prio_prop}).err);
  assert(d_clean.jetsam_band == 3);
  assert(!bsd_call(B_memorystatus_control, {6, 300, 10, 0, 0}).err);
  assert(ext_ok.jetsam_band == 10);

  // 2. Test B_proc_info DIRTYCONTROL (call 8: TRACK=1, SET=2, GET=3, CLEAR=4).
  uint32_t got_flags = 0;
  assert(!bsd_call(B_proc_info, {8, 304, 1 /*TRACK*/, 1 | 2 | 8 /*LAUNCH_IN_PROGRESS*/, 0, 0}).err);
  auto r = bsd_call(B_proc_info, {8, 304, 3 /*GET*/, 0, addr(&got_flags), sizeof got_flags});
  assert(!r.err && r.v0 == (1u | 2u | 4u) && got_flags == (1u | 2u | 4u) && d_clean.clean_since_ns == 0);
  assert(!bsd_call(B_proc_info, {8, 304, 4 /*CLEAR*/, 8, 0, 0}).err);
  r = bsd_call(B_proc_info, {8, 304, 3 /*GET*/, 0, 0, 0});
  assert(!r.err && r.v0 == (1u | 2u) && d_clean.clean_since_ns > 0);
  assert(!bsd_call(B_proc_info, {8, 305, 1 /*TRACK*/, 1 | 2, 0, 0}).err);
  assert(!bsd_call(B_proc_info, {8, 305, 2 /*SET*/, 1, 0, 0}).err);
  r = bsd_call(B_proc_info, {8, 305, 3 /*GET*/, 0, 0, 0});
  assert(!r.err && r.v0 == (1u | 2u | 4u) && d_dirty.clean_since_ns == 0);
  assert(!bsd_call(B_proc_info, {8, 306, 1 /*TRACK*/, 1 | 2, 0, 0}).err);
  assert(!bsd_call(B_proc_info, {8, 307, 1 /*TRACK*/, 1 | 2, 0, 0}).err);
  assert(!bsd_call(B_proc_info, {8, 308, 1 /*TRACK*/, 1 | 2, 0, 0}).err);

  // 3. Test B_pid_suspend / B_pid_resume timestamp tracking.
  assert(!bsd_call(B_pid_suspend, {300}).err);
  const int64_t t_susp = ext_ok.suspended_since_ns;
  assert(ext_ok.suspend_count == 1 && t_susp > 0);
  assert(!bsd_call(B_pid_suspend, {300}).err);
  assert(ext_ok.suspend_count == 2 && ext_ok.suspended_since_ns == t_susp);
  assert(!bsd_call(B_pid_resume, {300}).err);
  assert(ext_ok.suspend_count == 1 && ext_ok.suspended_since_ns == t_susp);
  assert(!bsd_call(B_pid_resume, {300}).err);
  assert(ext_ok.suspend_count == 0 && ext_ok.suspended_since_ns == 0);
  assert(!bsd_call(B_pid_suspend, {300}).err);
  assert(!bsd_call(B_pid_suspend, {301}).err);
  assert(!bsd_call(B_pid_suspend, {302}).err);
  assert(!bsd_call(B_pid_suspend, {303}).err);

  // 4. Deterministic timeline for idle reclamation & exponential respawn backoff.
  constexpr int64_t kSec = 1000000000LL;
  const int64_t t0 = 1000 * kSec;
  ext_ok.suspended_since_ns = t0;
  ext_poster.suspended_since_ns = t0 - 200 * kSec;
  ext_coll.suspended_since_ns = t0 - 200 * kSec;
  ext_widget.suspended_since_ns = t0 - 200 * kSec;
  d_clean.clean_since_ns = t0;
  d_prot.clean_since_ns = t0 - 200 * kSec;
  app_clean.clean_since_ns = t0 - 200 * kSec;
  d_slow.clean_since_ns = t0 + 10000 * kSec;  // not clean yet

  // At t0 + 29 s: nothing eligible (ext needs 30 s, daemon needs 60 s).
  g_fake_killed.clear();
  assert(jetsam_reclaim_idle(t0 + 29 * kSec, 55, 550000, 1000000, fake_killer) == 0);
  assert(g_fake_killed.empty());

  // At t0 + 30 s: only ext_ok (3000) is reaped; protected poster/widget extensions untouched.
  g_fake_killed.clear();
  assert(jetsam_reclaim_idle(t0 + 30 * kSec, 55, 550000, 1000000, fake_killer) == 1);
  assert(g_fake_killed.size() == 1 && g_fake_killed[0] == 3000);

  // At t0 + 60 s: d_clean (3004) is reaped; ext_ok still in 60 s cooldown (killed at t0+30);
  // d_dirty, d_prot, app_clean never touched!
  g_fake_killed.clear();
  assert(jetsam_reclaim_idle(t0 + 60 * kSec, 55, 550000, 1000000, fake_killer) == 1);
  assert(g_fake_killed.size() == 1 && g_fake_killed[0] == 3004);

  // Test exponential backoff on ext_ok (killed #1 at t0 + 30 s):
  //   t0 + 89 s (59 s elapsed < 60 s) -> skipped
  //   t0 + 90 s (60 s elapsed)        -> Kill #2 (rapid #1, cooldown -> 120 s)
  //   t0 + 209 s (119 s < 120 s)      -> skipped
  //   t0 + 210 s (120 s elapsed)      -> Kill #3 (rapid #2, cooldown -> 240 s)
  //   t0 + 449 s (239 s < 240 s)      -> skipped
  //   t0 + 450 s (240 s elapsed)      -> rapid_respawns == 2 -> PERMANENT SKIP!
  //   t0 + 5000 s                     -> STILL permanently skipped!
  d_clean.dirty_flags = 0;  // pause d_clean while verifying ext_ok's exact backoff curve
  g_fake_killed.clear();
  assert(jetsam_reclaim_idle(t0 + 89 * kSec, 55, 550000, 1000000, fake_killer) == 0);
  assert(jetsam_reclaim_idle(t0 + 90 * kSec, 55, 550000, 1000000, fake_killer) == 1);
  assert(g_fake_killed.back() == 3000);
  assert(jetsam_reclaim_idle(t0 + 209 * kSec, 55, 550000, 1000000, fake_killer) == 0);
  assert(jetsam_reclaim_idle(t0 + 210 * kSec, 55, 550000, 1000000, fake_killer) == 1);
  assert(g_fake_killed.back() == 3000);
  assert(jetsam_reclaim_idle(t0 + 449 * kSec, 55, 550000, 1000000, fake_killer) == 0);
  assert(jetsam_reclaim_idle(t0 + 450 * kSec, 55, 550000, 1000000, fake_killer) == 0);
  assert(jetsam_reclaim_idle(t0 + 5000 * kSec, 30, 300000, 1000000, fake_killer) == 0);

  // Non-rapid respawn (returning long after rapid window) resets backoff and is still reaped.
  d_slow.clean_since_ns = t0 + 6000 * kSec;
  g_fake_killed.clear();
  assert(jetsam_reclaim_idle(t0 + 6100 * kSec, 55, 550000, 1000000, fake_killer) == 1);
  assert(g_fake_killed[0] == 3008);
  // 400 s later (> 60 s + 120 s rapid window): resets rapid_respawns and reaps cleanly again.
  g_fake_killed.clear();
  assert(jetsam_reclaim_idle(t0 + 6500 * kSec, 55, 550000, 1000000, fake_killer) == 1);
  assert(g_fake_killed[0] == 3008);
}

}  // namespace idroid::proc

int main() {
  test("chronod widget debug: shown_as_debugged + SHORTBSDINFO + KERN_PROC_PID",
       idroid::proc::test_chronod_widget_debug);
  test("Jetsam: memorystatus_control, DIRTYCONTROL, suspend/resume, idle reap & backoff",
       idroid::proc::test_jetsam_syscalls_and_reclaim);
  printf("ALL %d V31 PROC/JETSAM TESTS PASSED\n", tests);
}

#else

using namespace idroid;
using namespace idroid::gen;
namespace d = idroid::darwin;

template <typename T>
static uint64_t addr(T* p) { return reinterpret_cast<uint64_t>(p); }

static ucontext_t context;
static ThreadHost* host_th;
static trap::Sys bsd_call(int n, std::initializer_list<uint64_t> args) {
  if (!host_th) host_th = thread_prepare();
  uint64_t a[8]{};
  std::copy(args.begin(), args.end(), a);
  trap::Ctx c{&context, host_th};
  return trap::bsd(c, n, a);
}

static uint64_t mach_call(int n, std::initializer_list<uint64_t> args) {
  if (!host_th) host_th = thread_prepare();
  uint64_t a[8]{};
  std::copy(args.begin(), args.end(), a);
  trap::Ctx c{&context, host_th};
  return trap::mach(c, n, a);
}

static void boot(int32_t pid = 1) {
  log_init();
  shm::init();
  ipc::init(pid);
  proc::init_first(pid);
}

// ---- V31_WL_KNOTE_REREG ---------------------------------------------------------

namespace idroid::kevent {

static Kev make_wl_kev(uint64_t ident, uint16_t flags, uint32_t fflags) {
  Kev k{};
  k.ident = ident;
  k.filter = EVFILT_WORKLOOP;
  k.flags = flags;
  k.fflags = fflags;
  return k;
}

static void test_wl_knote_rereg() {
  boot();
  reset_after_fork();
  const uint64_t wl_id = 0x12345678ull;
  const uint64_t ident = 0x5555ull;
  int kq = -1;
  {
    KevHold h;
    kq = find_workloop(wl_id, true);
    assert(kq >= 0);
    g_kqs[kq].held = true;
  }

  // 1. Pre-posted non-delete SYNC_WAKE before SYNC_WAIT returns immediately.
  {
    KevHold h;
    assert(apply_workloop(kq, make_wl_kev(ident, EV_ADD, NOTE_WL_SYNC_WAKE)) == 0);
    assert(apply_workloop(kq, make_wl_kev(ident, EV_ADD, NOTE_WL_SYNC_WAIT)) == 0);
    int idx = find(kq, ident, EVFILT_WORKLOOP, 0, false);
    assert(idx >= 0 && !g_knotes[idx].wl_woken && g_knotes[idx].wait_over == nullptr);
    detach_knote(idx);
  }

  // 2. Steal/detach while sleeping in SYNC_WAIT + slot reuse -> must NOT return early,
  //    must re-register on a new slot, and wake only on real NOTE_WL_SYNC_WAKE | EV_DELETE.
  struct WaitCtx {
    int kq;
    uint64_t ident;
    std::atomic<bool> returned{false};
    int rc = -1;
  } wctx{kq, ident, false, -1};

  pthread_t waiter;
  assert(!pthread_create(&waiter, nullptr, [](void* arg) -> void* {
    auto* w = static_cast<WaitCtx*>(arg);
    KevHold h;
    w->rc = apply_workloop(w->kq, make_wl_kev(w->ident, EV_ADD, NOTE_WL_SYNC_WAIT));
    w->returned.store(true, std::memory_order_release);
    return nullptr;
  }, &wctx));

  // Wait until waiter is sleeping on its knote.
  int first_slot = -1;
  for (int tries = 0; tries < 500; ++tries) {
    {
      KevHold h;
      int idx = find(kq, ident, EVFILT_WORKLOOP, 0, false);
      if (idx >= 0 && g_wl_waiters[idx] == 1 && g_knotes[idx].wait_over != nullptr) {
        first_slot = idx;
        break;
      }
    }
    usleep(1000);
  }
  assert(first_slot >= 0);

  // Detach via NOTE_WL_THREAD_REQUEST | EV_DELETE (NOT a SYNC_WAKE!) and immediately recycle
  // the freed slot for an unrelated knote so the waiter must re-register on a different slot.
  {
    KevHold h;
    assert(apply_workloop(kq, make_wl_kev(ident, EV_DELETE, NOTE_WL_THREAD_REQUEST)) == 0);
    int stolen = free_knote();
    assert(stolen == first_slot);
    g_knotes[stolen] = {};
    attach_knote(stolen, kq);
    g_knotes[stolen].kev = make_wl_kev(0x9999ull, EV_ADD, 0);
  }

  // Wait for waiter to re-register a fresh knote for `ident` on a new slot.
  int new_slot = -1;
  for (int tries = 0; tries < 500; ++tries) {
    {
      KevHold h;
      int idx = find(kq, ident, EVFILT_WORKLOOP, 0, false);
      if (idx >= 0 && idx != first_slot && g_wl_waiters[idx] == 1 && g_knotes[idx].wait_over != nullptr) {
        new_slot = idx;
        break;
      }
    }
    usleep(1000);
  }
  assert(new_slot >= 0 && new_slot != first_slot);
  usleep(30000);
  assert(!wctx.returned.load(std::memory_order_acquire));  // did NOT spuriously return!

  // Now issue real NOTE_WL_SYNC_WAKE | EV_DELETE -> waiter wakes cleanly and returns 0.
  {
    KevHold h;
    assert(apply_workloop(kq, make_wl_kev(ident, EV_DELETE, NOTE_WL_SYNC_WAKE)) == 0);
  }
  assert(!pthread_join(waiter, nullptr));
  assert(wctx.returned.load() && wctx.rc == 0);
  {
    KevHold h;
    assert(g_wl_waiters[first_slot] == 0 && g_wl_waiters[new_slot] == 0);
    assert(find(kq, ident, EVFILT_WORKLOOP, 0, false) < 0);
    detach_knote(first_slot);
  }

  // 3. Workloop destroyed/reclaimed after non-wake detach -> waiter exits cleanly without
  //    attaching to a different workloop.
  WaitCtx wctx2{kq, ident, false, -1};
  assert(!pthread_create(&waiter, nullptr, [](void* arg) -> void* {
    auto* w = static_cast<WaitCtx*>(arg);
    KevHold h;
    w->rc = apply_workloop(w->kq, make_wl_kev(w->ident, EV_ADD, NOTE_WL_SYNC_WAIT));
    w->returned.store(true, std::memory_order_release);
    return nullptr;
  }, &wctx2));

  int slot2 = -1;
  for (int tries = 0; tries < 500; ++tries) {
    {
      KevHold h;
      int idx = find(kq, ident, EVFILT_WORKLOOP, 0, false);
      if (idx >= 0 && g_wl_waiters[idx] == 1) { slot2 = idx; break; }
    }
    usleep(1000);
  }
  assert(slot2 >= 0);
  {
    KevHold h;
    g_kqs[kq].held = false;
    detach_knote(slot2);
    assert(reclaim_workloops() >= 1);
    assert(!g_kqs[kq].used);
  }
  assert(!pthread_join(waiter, nullptr));
  assert(wctx2.returned.load() && wctx2.rc == 0);
  {
    KevHold h;
    assert(g_wl_waiters[slot2] == 0 && !g_kqs[kq].used);
  }
}

}  // namespace idroid::kevent

// ---- V31_VOUCHER_CANON ----------------------------------------------------------

namespace idroid::ipc {

static int count_live_vouchers() {
  IpcHold h;
  int n = 0;
  for (uint32_t id = g->vouchers; id; id = g->ports[id].io_next) {
    assert(g->ports[id].used && g->ports[id].alive && g->ports[id].kobj == mig::Kobj::kVoucher);
    ++n;
  }
  return n;
}

static void test_voucher_canon_and_extract() {
  boot();
  struct Recipe { uint32_t key, cmd, prev, size; uint32_t persona; };
  auto make_voucher = [&](uint32_t persona) -> uint32_t {
    Recipe rec{3 /*BANK*/, 611 /*MODIFY_PERSONA*/, 0, 4, persona};
    uint32_t out = 0;
    assert(mach_call(M_host_create_mach_voucher_trap,
                     {kHostName, addr(&rec), sizeof rec, addr(&out)}) == 0);
    assert(out != 0);
    return out;
  };

  // Same persona canonicalizes to one Port and the same name in this task.
  const uint32_t v1 = make_voucher(1000);
  const uint32_t v2 = make_voucher(1000);
  assert(v1 == v2);
  assert(count_live_vouchers() == 1);
  uint32_t refs = 0;
  assert(port_get_refs(g_task, v1, 0 /*SEND*/, &refs) == 0 && refs == 2);
  uint64_t pdata = 0;
  assert(kobject_of(v1, &pdata) == mig::Kobj::kVoucher && pdata == 1000);

  // Distinct personas get distinct canonical ports linked via g->vouchers.
  const uint32_t v_other = make_voucher(1001);
  const uint32_t v_sys = make_voucher(99);
  assert(v_other != v1 && v_sys != v1 && v_sys != v_other);
  assert(count_live_vouchers() == 3);

  // Cross-task canonicalization: a second task requesting persona 1000 shares the SAME Port id.
  uint32_t id_task0 = 0;
  {
    IpcHold h;
    id_task0 = entry(v1)->port;
  }
  const int task1 = task_create_for_spawn(2, g_task);
  assert(task1 >= 0);
  const int saved_task = g_task;
  become_task(task1);
  const uint32_t v1_t1 = voucher_port(1000);
  assert(v1_t1 != 0);
  {
    IpcHold h;
    assert(entry(v1_t1)->port == id_task0);
    assert(g->ports[id_task0].srights == 3);
  }
  assert(port_deallocate(v1_t1) == 0);
  become_task(saved_task);
  task_destroy(task1, 2);

  // Heavy churn for the same persona never leaks ports.
  const uint32_t hi_before = g->port_hi;
  for (int i = 0; i < 500; ++i) {
    uint32_t vn = make_voucher(1000);
    assert(vn == v1);
    assert(port_deallocate(vn) == 0);
  }
  assert(g->port_hi == hi_before);
  assert(count_live_vouchers() == 3);

  // Test M_mach_voucher_extract_attr_recipe_trap.
  uint32_t buf[16]{};
  uint32_t room = 5121;
  assert(static_cast<int32_t>(mach_call(M_mach_voucher_extract_attr_recipe_trap,
                                        {v1, 3, addr(buf), addr(&room)})) == -307);
  room = 64;
  assert(mach_call(M_mach_voucher_extract_attr_recipe_trap,
                   {0, 3, addr(buf), addr(&room)}) == MACH_SEND_INVALID_DEST);
  assert(mach_call(M_mach_voucher_extract_attr_recipe_trap,
                   {kTaskName, 3, addr(buf), addr(&room)}) == MACH_SEND_INVALID_DEST);
  // Non-bank key returns size 0 + KERN_SUCCESS.
  room = 64;
  assert(mach_call(M_mach_voucher_extract_attr_recipe_trap,
                   {v1, 1 /*ATM*/, addr(buf), addr(&room)}) == 0);
  assert(room == 0);
  // Bank key with room < 16 returns KERN_NO_SPACE (3).
  room = 15;
  assert(mach_call(M_mach_voucher_extract_attr_recipe_trap,
                   {v1, 3 /*BANK*/, addr(buf), addr(&room)}) == 3);
  // Bank key with room >= 16 writes {3, 0, 0, 0} and sets room = 16.
  memset(buf, 0xaa, sizeof buf);
  room = 64;
  assert(mach_call(M_mach_voucher_extract_attr_recipe_trap,
                   {v1, 3 /*BANK*/, addr(buf), addr(&room)}) == 0);
  assert(room == 16 && buf[0] == 3 && buf[1] == 0 && buf[2] == 0 && buf[3] == 0);

  // Release all refs to persona 1000 -> unlinks cleanly from g->vouchers, others stay.
  assert(port_deallocate(v1) == 0);
  assert(count_live_vouchers() == 3);  // still 1 ref left
  assert(port_deallocate(v1) == 0);
  assert(count_live_vouchers() == 2);  // unlinked on free_port
  assert(port_deallocate(v_other) == 0);
  assert(port_deallocate(v_sys) == 0);
  assert(count_live_vouchers() == 0);

  // Recreate after full unlink works cleanly.
  const uint32_t v_again = make_voucher(1000);
  assert(v_again != 0 && count_live_vouchers() == 1);
  assert(port_deallocate(v_again) == 0 && count_live_vouchers() == 0);
}

}  // namespace idroid::ipc

// ---- V31_IOKIT_BINPARSER_OFF ----------------------------------------------------

namespace idroid::iokit {

static void push_u32(std::vector<uint8_t>& b, uint32_t w) {
  b.insert(b.end(), reinterpret_cast<uint8_t*>(&w), reinterpret_cast<uint8_t*>(&w) + 4);
}

static void push_str_bytes(std::vector<uint8_t>& b, const void* s, size_t n) {
  const auto* p = static_cast<const uint8_t*>(s);
  b.insert(b.end(), p, p + n);
  while (b.size() & 3) b.push_back(0);
}

static void test_binparser_offsets() {
  // 1. Round-trip serialize + parse of nested types.
  Value orig;
  orig.t = Value::kDict;
  Value num; num.t = Value::kNumber; num.bits = 64; num.num = 0x1122334455667788ull;
  Value bval; bval.t = Value::kBool; bval.b = true;
  Value data; data.t = Value::kData; data.s = std::string("\x01\x02\x03\x04\x05", 5);
  Value arr; arr.t = Value::kArray; arr.arr.push_back(num); arr.arr.push_back(bval);
  orig.dict.emplace_back("num", num);
  orig.dict.emplace_back("arr", arr);
  orig.dict.emplace_back("data", data);

  std::vector<uint8_t> wire = {0xd3, 0, 0, 0};
  ser(wire, orig, true);
  Value parsed;
  assert(BinParser(wire.data(), wire.size()).parse(&parsed));
  assert(equal(orig, parsed));

  // 2. Back-references including nested container back-ref & end-bit independence:
  //    obj 0: root Dict (3 entries)
  //      obj 1: Symbol "k1\0"
  //      obj 2: Array (2 items):
  //        obj 3: String "shared"
  //        obj 4: Number 42 (end=1)
  //      obj 5: Symbol "k2\0"
  //      obj 6: Dict (1 entry):
  //        Ref(1) (end=0) -> Ref(3) (end=1)  [nested ref inside container!]
  //      Ref(1) -> wait: use new key obj 7: Symbol "dup\0"
  //      Ref(6) (end=1)                      [ref to container that itself contains refs!]
  std::vector<uint8_t> refwire = {0xd3, 0, 0, 0};
  push_u32(refwire, 0x81000003u);             // obj 0: root Dict (3 entries, end=1)
  push_u32(refwire, 0x08000003u);             // obj 1: Symbol "k1\0"
  push_str_bytes(refwire, "k1", 3);
  push_u32(refwire, 0x02000002u);             // obj 2: Array (2)
  push_u32(refwire, 0x09000006u);             // obj 3: String "shared" (end=0)
  push_str_bytes(refwire, "shared", 6);
  push_u32(refwire, 0x84000040u);             // obj 4: Number 42 (64-bit, end=1)
  uint64_t fortytwo = 42;
  push_str_bytes(refwire, &fortytwo, 8);
  push_u32(refwire, 0x08000003u);             // obj 5: Symbol "k2\0"
  push_str_bytes(refwire, "k2", 3);
  push_u32(refwire, 0x01000001u);             // obj 6: Dict (1 entry, end=0)
  push_u32(refwire, 0x0C000001u);             //   key = Ref(1) ("k1", end=0)
  push_u32(refwire, 0x8C000003u);             //   val = Ref(3) ("shared", end=1)
  push_u32(refwire, 0x08000004u);             // obj 7: Symbol "dup\0"
  push_str_bytes(refwire, "dup", 4);
  push_u32(refwire, 0x8C000006u);             // val = Ref(6) (end=1) -> nested read_again!

  Value rp;
  assert(BinParser(refwire.data(), refwire.size()).parse(&rp));
  assert(rp.t == Value::kDict && rp.dict.size() == 3);
  const Value* k1v = rp.get("k1");
  assert(k1v && k1v->t == Value::kArray && k1v->arr.size() == 2);
  assert(k1v->arr[0].t == Value::kString && k1v->arr[0].s == "shared");
  assert(k1v->arr[1].t == Value::kNumber && k1v->arr[1].num == 42);
  const Value* k2v = rp.get("k2");
  const Value* dupv = rp.get("dup");
  assert(k2v && dupv && equal(*k2v, *dupv));
  assert(dupv->get("k1") && dupv->get("k1")->s == "shared");

  // 3. Reject cyclic self-reference (container referencing obj 0 while incomplete).
  std::vector<uint8_t> cyclic = {0xd3, 0, 0, 0};
  push_u32(cyclic, 0x82000001u);              // obj 0: Array (1)
  push_u32(cyclic, 0x8C000000u);              // Ref(0) while obj 0 incomplete!
  Value bad;
  assert(!BinParser(cyclic.data(), cyclic.size()).parse(&bad));

  // 4. Reject out-of-range reference.
  std::vector<uint8_t> oob = {0xd3, 0, 0, 0};
  push_u32(oob, 0x82000001u);                 // obj 0: Array (1)
  push_u32(oob, 0x8C000005u);                 // Ref(5) >= objs_.size()
  assert(!BinParser(oob.data(), oob.size()).parse(&bad));
}

}  // namespace idroid::iokit

// ---- V31_LEAN_SERVICES ----------------------------------------------------------

static std::string read_all_fd(int fd) {
  std::string out;
  char buf[4096];
  for (;;) {
    ssize_t n = read(fd, buf, sizeof buf);
    assert(n >= 0);
    if (n == 0) break;
    out.append(buf, static_cast<size_t>(n));
  }
  return out;
}

static size_t count_substr(const std::string& hay, const std::string& needle) {
  size_t c = 0, pos = 0;
  while ((pos = hay.find(needle, pos)) != std::string::npos) {
    ++c;
    pos += needle.size();
  }
  return c;
}

static void test_lean_services_overlay() {
  boot(1);  // PID 1 (launchd)
  char dir[] = "/tmp/v31-lean-XXXXXX";
  assert(mkdtemp(dir));
  path::set_root(dir);
  const std::string root = dir;
  assert(!mkdir((root + "/private").c_str(), 0755));
  assert(!mkdir((root + "/private/var").c_str(), 0755));
  assert(!mkdir((root + "/private/var/db").c_str(), 0755));
  assert(!mkdir((root + "/private/var/db/com.apple.xpc.launchd").c_str(), 0755));
  assert(!symlink("private/var", (root + "/var").c_str()));

  const std::string orig_xml =
      "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
      "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n"
      "<plist version=\"1.0\">\n"
      "<dict>\n"
      "\t<key>com.apple.sharingd</key>\n"
      "\t<false/>\n"
      "\t<key>com.apple.custom.keep</key>\n"
      "\t<true/>\n"
      "</dict>\n"
      "</plist>\n";
  const std::string host_plist = root + "/private/var/db/com.apple.xpc.launchd/disabled.plist";
  {
    int fd = open(host_plist.c_str(), O_CREAT | O_WRONLY | O_TRUNC, 0644);
    assert(fd >= 0 && write(fd, orig_xml.data(), orig_xml.size()) == static_cast<ssize_t>(orig_xml.size()));
    close(fd);
  }

  const char* gpath_priv = "/private/var/db/com.apple.xpc.launchd/disabled.plist";
  const char* gpath_var = "/var/db/com.apple.xpc.launchd/disabled.plist";

  // 1. lean_mode == 0: exact passthrough.
  proc::g_lean_mode = 0;
  auto r = bsd_call(B_open, {addr(gpath_priv), d::O_RDONLY_, 0});
  assert(!r.err);
  const int fd0 = static_cast<int>(r.v0);
  assert(read_all_fd(fd0) == orig_xml);
  close(fd0);

  // 2. lean_mode == 1 (Tier 1): overlay returned via /private/var and /var symlink, fstat matches,
  //    existing key deduplicated, Tier 2 & protected services excluded, O_CLOEXEC respected.
  proc::g_lean_mode = 1;
  r = bsd_call(B_open, {addr(gpath_var), d::O_RDONLY_ | d::O_CLOEXEC_, 0});
  assert(!r.err);
  const int fd1 = static_cast<int>(r.v0);
  assert((fcntl(fd1, F_GETFD) & FD_CLOEXEC) != 0);
  d::stat64_ st{};
  assert(!bsd_call(B_fstat64, {uint64_t(fd1), addr(&st)}).err);
  const std::string xml1 = read_all_fd(fd1);
  close(fd1);
  assert(static_cast<uint64_t>(st.size) == xml1.size());
  assert((st.mode & 0777) == 0644);
  d::stat64_ st_path{};
  assert(!bsd_call(B_stat64, {addr(gpath_priv), addr(&st_path)}).err);
  assert(static_cast<uint64_t>(st_path.size) == xml1.size());
  assert((st_path.mode & 0777) == 0644);
  assert(xml1.find("<?xml version=\"1.0\"") == 0);
  assert(xml1.find("</dict>\n</plist>\n") != std::string::npos);
  // Deduplication: pre-existing com.apple.sharingd appears ONCE and keeps its original <false/>.
  assert(count_substr(xml1, "<key>com.apple.sharingd</key>") == 1);
  assert(xml1.find("<key>com.apple.sharingd</key>\n\t<false/>") != std::string::npos);
  assert(count_substr(xml1, "<key>com.apple.custom.keep</key>") == 1);
  // Tier 1 services added.
  for (const char* lbl : {"com.apple.assistantd", "com.apple.dasd", "com.apple.passd",
                          "com.apple.photoanalysisd", "com.apple.searchd", "com.apple.analyticsd",
                          "com.apple.corespotlightservice", "com.apple.airplayxpchelper"}) {
    std::string k = std::string("<key>") + lbl + "</key>\n\t<true/>\n";
    assert(count_substr(xml1, k) == 1);
  }
  // Tier 2 & never-disable services must NOT be added in Tier 1.
  for (const char* lbl : {"com.apple.chronod", "com.apple.liveactivitiesd", "com.apple.linkd",
                          "com.apple.mobileassetd", "com.apple.nanoregistryd", "com.apple.calaccessd",
                          "com.apple.iconservicesagent", "com.apple.lsd", "com.apple.locationd",
                          "com.apple.audiomxd"}) {
    assert(xml1.find(std::string("<key>") + lbl + "</key>") == std::string::npos);
  }

  // O_CLOEXEC unset is also respected.
  r = bsd_call(B_open, {addr(gpath_priv), d::O_RDONLY_, 0});
  assert(!r.err);
  assert((fcntl(static_cast<int>(r.v0), F_GETFD) & FD_CLOEXEC) == 0);
  close(static_cast<int>(r.v0));

  // 3. lean_mode == 2 (Tier 2 / --lean=minimal): adds linkd, liveactivitiesd, chronod.
  proc::g_lean_mode = 2;
  r = bsd_call(B_open, {addr(gpath_priv), d::O_RDONLY_, 0});
  assert(!r.err);
  const std::string xml2 = read_all_fd(static_cast<int>(r.v0));
  close(static_cast<int>(r.v0));
  for (const char* lbl : {"com.apple.linkd", "com.apple.liveactivitiesd", "com.apple.chronod"}) {
    assert(count_substr(xml2, std::string("<key>") + lbl + "</key>\n\t<true/>\n") == 1);
  }

  // 4. O_RDWR open also sees the merged overlay without ever mutating on-disk host_plist.
  r = bsd_call(B_open, {addr(gpath_priv), d::O_RDWR_, 0});
  assert(!r.err);
  assert(read_all_fd(static_cast<int>(r.v0)) == xml2);
  close(static_cast<int>(r.v0));
  {
    int rfd = open(host_plist.c_str(), O_RDONLY);
    assert(rfd >= 0);
    assert(read_all_fd(rfd) == orig_xml);
    close(rfd);
  }

  // 5. Empty <dict/> on disk expands cleanly.
  const std::string empty_xml = "<?xml version=\"1.0\"?>\n<plist version=\"1.0\">\n<dict/>\n</plist>\n";
  {
    int fd = open(host_plist.c_str(), O_WRONLY | O_TRUNC);
    assert(fd >= 0 && write(fd, empty_xml.data(), empty_xml.size()) == static_cast<ssize_t>(empty_xml.size()));
    close(fd);
  }
  r = bsd_call(B_open, {addr(gpath_priv), d::O_RDONLY_, 0});
  assert(!r.err);
  const std::string expanded = read_all_fd(static_cast<int>(r.v0));
  close(static_cast<int>(r.v0));
  assert(expanded.find("<dict>\n") != std::string::npos);
  assert(expanded.find("<key>com.apple.sharingd</key>\n\t<true/>\n") != std::string::npos);
  assert(expanded.find("</dict>\n</plist>\n") != std::string::npos);

  // Verify on-disk file was NEVER mutated by the overlay!
  {
    int fd = open(host_plist.c_str(), O_RDONLY);
    assert(fd >= 0 && read_all_fd(fd) == empty_xml);
    close(fd);
  }

  // 6. Non-PID-1 caller gets exact passthrough even with g_lean_mode == 2.
  const pid_t sub = fork();
  assert(sub >= 0);
  if (!sub) {
    boot(100);  // PID 100 != 1
    proc::g_lean_mode = 2;
    auto sr = bsd_call(B_open, {addr(gpath_priv), d::O_RDONLY_, 0});
    assert(!sr.err);
    assert(read_all_fd(static_cast<int>(sr.v0)) == empty_xml);
    close(static_cast<int>(sr.v0));
    _exit(0);
  }
  int st_sub = 0;
  assert(waitpid(sub, &st_sub, 0) == sub && WIFEXITED(st_sub) && WEXITSTATUS(st_sub) == 0);

  std::string clean = "rm -rf " + root;
  assert(!system(clean.c_str()));
}

int main() {
  test("workloop SYNC_WAIT: re-register on steal/detach & slot reuse, exit on reclaim",
       idroid::kevent::test_wl_knote_rereg);
  test("voucher canonicalization: per-persona reuse, cross-task, unlink, extract_attr_recipe",
       idroid::ipc::test_voucher_canon_and_extract);
  test("IOKit BinParser: offset index, nested back-refs, end-bit, cyclic & OOB rejection",
       idroid::iokit::test_binparser_offsets);
  test("Lean services: virtual disabled.plist overlay, dedup, Tier 1 vs 2, passthrough",
       test_lean_services_overlay);
  printf("ALL %d V31 CORE IKERNEL TESTS PASSED\n", tests);
}
#endif
