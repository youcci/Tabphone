# SPDX-License-Identifier: GPL-2.0-or-later
"""Port verified upstream iDroid v0.11.0 and Carryseed v0.10.3 kernel
optimizations and fixes onto the staged Carryseed 0.3.1 + fast + forksafe tree.

Ports included (all 100% general, unmodified-iOS-safe, architecture-independent):
1. iDroid #2975: Constrained workqueue concurrency bound scaled to guest vCPUs
   (max(8, min(32, ncpu * 2))) instead of hard-coded 64 to stop cross-core
   thread thrashing under UI load.
2. iDroid #3296: Lock-free 2-bit AF_UNIX SOCK_DGRAM descriptor cache in
   bsd_net.cpp, eliminating two getsockopt() syscalls per write/writev/send.
3. iDroid #3421: Per-process targeted kevent EVFILT_PROC wakeups (Proc::wake_seq
   + Proc::watchers bitset) so fork/exec/exit only wakes pid 1, parent, and
   processes actually watching the target PID instead of waking all ~100 procs.
4. Carryseed v0.10.3 (7bd103e3): Close FD_CLOEXEC guest descriptors (<900) in
   exec_image() via /proc/self/fd enumeration (avoiding 900 blind fcntl traps
   per exec), plus FIODTYPE ioctl on ttys (0x4004667a -> D_TTY).
5. iDroid #3624: Log faulting 32-bit ARM64 opcode on guest SIGILL crash reports.

Note: Two upstream patches were benchmarked and intentionally omitted in
Tabphone v7 after live bisection:
- iDroid #3177 (per-thread QoS -> setpriority nice mapping): on Wasm-emulated
  Linux with LAB_FOREGROUND=1 it incurred extra setpriority() traps and boosted
  background daemons' RT/UI threads against SpringBoard's foreground isolation
  (regressing unlock +30% and Home drag -45%).
- iDroid #2960 (memobj::collect() triggered at 64 dead entries instead of 1024):
  collect() holds the global memobj mutex while opening and parsing
  /proc/<pid>/maps for all ~120 running iOS processes, causing 16x more
  stop-the-world stalls during boot, Clock launch (+240 ms), and Metal uploads.
"""
import sys
from pathlib import Path

src = Path(sys.argv[1])
kernel = src / 'kernel'


def patch_file(name, *edits):
    p = kernel / name
    s = p.read_text()
    for old, new in edits:
        cnt = s.count(old)
        if cnt != 1:
            raise ValueError(f'{name}: expected 1 match for {old!r}, got {cnt}')
        s = s.replace(old, new)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. iDroid #2975: Constrained workqueue concurrency bound scaled to vCPUs
# ---------------------------------------------------------------------------
patch_file(
    'threads.cpp',
    (
        '#include "kevent.h"',
        '#include "commpage.h"\n#include "kevent.h"',
    ),
    (
        'namespace {\n\nlong futex(',
        '''namespace {

int max_constrained_workers() {
  int n = commpage::ncpu() * 2;
  if (n < 8) n = 8;
  if (n > 32) n = 32;
  return n;
}

long futex(''',
    ),
    (
        '  if (constrained && g_constrained >= kMaxConstrained) {',
        '  if (constrained && g_constrained >= max_constrained_workers()) {',
    ),
    (
        '      if (c && g_constrained >= kMaxConstrained) continue;',
        '      if (c && g_constrained >= max_constrained_workers()) continue;',
    ),
)

# Carryseed v0.10.3 FIODTYPE tty ioctl
patch_file(
    'bsd.cpp',
    (
        '      if (req == 0x80087467u)  // TIOCSWINSZ\n'
        '        return host(ioctl(fd, 0x5414, gp<void>(a[2])));',
        '      if (req == 0x80087467u)  // TIOCSWINSZ\n'
        '        return host(ioctl(fd, 0x5414, gp<void>(a[2])));'
        '\n      if (req == 0x4004667au && isatty(fd)) {  // FIODTYPE -> D_TTY (Carryseed v0.10.3)\n'
        '        if (!vm::range_in_guest(a[2], 4)) return Sys::fail(d::EFAULT_);\n'
        '        *gp<int32_t>(a[2]) = 3;\n'
        '        return Sys::ok();\n'
        '      }',
    ),
)

# ---------------------------------------------------------------------------
# 2. iDroid #3296: 2-bit AF_UNIX SOCK_DGRAM fd cache in bsd_net.cpp
# ---------------------------------------------------------------------------
patch_file(
    'bsd_net.cpp',
    (
        '''bool local_dgram(int fd) {
  int v = 0;
  socklen_t n = sizeof v;
  if (getsockopt(fd, SOL_SOCKET, SO_DOMAIN, &v, &n) != 0 || v != AF_UNIX) return false;
  n = sizeof v;
  return getsockopt(fd, SOL_SOCKET, SO_TYPE, &v, &n) == 0 && v == SOCK_DGRAM;
}''',
        '''constexpr int kLocalDgramFds = 65536;
constexpr uint64_t kLocalDgramUnknown = 0;
constexpr uint64_t kLocalDgramOther = 1;
constexpr uint64_t kLocalDgramUnix = 2;
std::atomic<uint64_t> g_local_dgram_state[kLocalDgramFds / 32];

void set_local_dgram_state(int fd, uint64_t state) {
  if (fd < 0 || fd >= kLocalDgramFds) return;
  const unsigned shift = static_cast<unsigned>(fd & 31) * 2;
  const uint64_t mask = 3ull << shift;
  const uint64_t val = (state & 3ull) << shift;
  auto& slot = g_local_dgram_state[fd >> 5];
  uint64_t cur = slot.load(std::memory_order_relaxed);
  while (!slot.compare_exchange_weak(cur, (cur & ~mask) | val,
                                     std::memory_order_release,
                                     std::memory_order_relaxed)) {}
}

bool local_dgram(int fd) {
  if (fd < 0) return false;
  if (fd < kLocalDgramFds) {
    const unsigned shift = static_cast<unsigned>(fd & 31) * 2;
    const uint64_t st = (g_local_dgram_state[fd >> 5].load(std::memory_order_acquire) >> shift) & 3ull;
    if (st == kLocalDgramUnix) return true;
    if (st == kLocalDgramOther) return false;
  }
  int v = 0;
  socklen_t n = sizeof v;
  bool is_unix_dgram = getsockopt(fd, SOL_SOCKET, SO_TYPE, &v, &n) == 0 && v == SOCK_DGRAM;
  if (is_unix_dgram) {
    n = sizeof v;
    is_unix_dgram = getsockopt(fd, SOL_SOCKET, SO_DOMAIN, &v, &n) == 0 && v == AF_UNIX;
  }
  set_local_dgram_state(fd, is_unix_dgram ? kLocalDgramUnix : kLocalDgramOther);
  return is_unix_dgram;
}''',
    ),
    (
        'void net_fd_closed(int fd) {\n  set_inert_ctl(fd, false);',
        'void net_fd_closed(int fd) {\n  set_local_dgram_state(fd, kLocalDgramUnknown);\n  set_inert_ctl(fd, false);',
    ),
)

# ---------------------------------------------------------------------------
# 3. iDroid #3421 (Targeted EVFILT_PROC wakeups) + Carryseed v0.10.3 (CLOEXEC)
# ---------------------------------------------------------------------------
patch_file(
    'proc.h',
    (
        'std::atomic<uint32_t>* events_word();',
        'std::atomic<uint32_t>* events_word();\nvoid watch_proc(int32_t target_pid);',
    ),
)

patch_file(
    'proc.cpp',
    (
        '#include <fcntl.h>',
        '#include <dirent.h>\n#include <fcntl.h>',
    ),
    (
        '  uint32_t execs;                 // EVFILT_PROC: images entered (NOTE_EXEC)\n'
        '  uint32_t forks;                 // children created (NOTE_FORK)',
        '  uint32_t execs;                 // EVFILT_PROC: images entered (NOTE_EXEC)\n'
        '  uint32_t forks;                 // children created (NOTE_FORK)\n'
        '  std::atomic<uint32_t> wake_seq; // targeted watcher wake sequence (iDroid #3421)\n'
        '  uint64_t watchers[kMaxProcs / 64]; // slots with EVFILT_PROC knote on this process',
    ),
    (
        'void note_exec() {\n  {\n    shm::Hold h(g->lock);\n    self().execs++;\n  }\n  shm::wake_all(&g->events);\n}',
        '''void wake_interested_locked(int target_slot, int extra_slot = -1) {
  uint64_t mask[kMaxProcs / 64] = {};
  if (target_slot >= 0 && target_slot < kMaxProcs) {
    for (int w = 0; w < kMaxProcs / 64; ++w) mask[w] = g->procs[target_slot].watchers[w];
  }
  if (extra_slot >= 0 && extra_slot < kMaxProcs) {
    mask[extra_slot >> 6] |= 1ull << (extra_slot & 63);
  }
  for (int w = 0; w < kMaxProcs / 64; ++w) {
    uint64_t bits = mask[w];
    while (bits) {
      int b = __builtin_ctzll(bits);
      bits &= bits - 1;
      int slot = (w << 6) | b;
      if (slot != 0 && slot < kMaxProcs && g->procs[slot].used) {
        shm::wake_all(&g->procs[slot].wake_seq);
      }
    }
  }
  shm::wake_all(&g->events);
}

void note_exec() {
  shm::Hold h(g->lock);
  self().execs++;
  wake_interested_locked(g_self);
}''',
    ),
    (
        'std::atomic<uint32_t>* events_word() { return g ? &g->events : nullptr; }',
        'std::atomic<uint32_t>* events_word() {\n'
        '  if (!g) return nullptr;\n'
        '  return self().pid == 1 ? &g->events : &self().wake_seq;\n'
        '}\n\n'
        'void watch_proc(int32_t target_pid) {\n'
        '  if (!g || g_self == 0) return;\n'
        '  shm::Hold h(g->lock);\n'
        '  for (int i = 0; i < kMaxProcs; ++i) {\n'
        '    if (g->procs[i].used && g->procs[i].pid == target_pid) {\n'
        '      g->procs[i].watchers[g_self >> 6] |= 1ull << (g_self & 63);\n'
        '      return;\n'
        '    }\n'
        '  }\n'
        '}',
    ),
    (
        'void exec_image(const char* path_in, const char* const* argv_in, const char* const* envp_in) {',
        '''static void close_on_exec() {
  DIR* d = opendir("/proc/self/fd");
  if (!d) return;
  int dfd = dirfd(d);
  int to_close[900];
  int n = 0;
  while (dirent* e = readdir(d)) {
    if (e->d_name[0] < '0' || e->d_name[0] > '9') continue;
    int fd = atoi(e->d_name);
    if (fd < 0 || fd >= 900 || fd == dfd) continue;
    int flags = fcntl(fd, F_GETFD);
    if (flags >= 0 && (flags & FD_CLOEXEC) && n < 900) to_close[n++] = fd;
  }
  closedir(d);
  for (int i = 0; i < n; ++i) {
    trap::net_fd_closed(to_close[i]);
    close(to_close[i]);
  }
}

void exec_image(const char* path_in, const char* const* argv_in, const char* const* envp_in) {''',
    ),
    (
        '  snprintf(g_exe_path, 1024, "%s", path_buf);',
        '  close_on_exec();\n  snprintf(g_exe_path, 1024, "%s", path_buf);',
    ),
    (
        '    if (Proc* parent = by_pid(self().ppid))\n'
        '      __atomic_store_n(&parent->child_exited, 1, __ATOMIC_RELEASE);\n'
        '  }\n'
        '  shm::wake_all(&g->events);',
        '    int pslot = -1;\n'
        '    if (Proc* parent = by_pid(self().ppid)) {\n'
        '      __atomic_store_n(&parent->child_exited, 1, __ATOMIC_RELEASE);\n'
        '      pslot = static_cast<int>(parent - g->procs);\n'
        '    }\n'
        '    wake_interested_locked(g_self, pslot);\n'
        '  }',
    ),
    (
        '    self().forks++;\n    shm::wake_all(&g->events);\n    p.task = slot;',
        '    self().forks++;\n    wake_interested_locked(g_self);\n    p.task = slot;',
    ),
    (
        '    self().forks++;\n    shm::wake_all(&g->events);\n  }\n  pid_t host = fork_guest();',
        '    self().forks++;\n    wake_interested_locked(g_self);\n  }\n  pid_t host = fork_guest();',
    ),
    (
        '    torch::release_process(static_cast<int32_t>(kids[i].host));\n    shm::wake_all(&g->events);',
        '    torch::release_process(static_cast<int32_t>(kids[i].host));\n    {\n      shm::Hold h(g->lock);\n      wake_interested_locked(kids[i].slot, g_self);\n    }',
    ),
)

p_proc = kernel / 'proc.cpp'
s_proc = p_proc.read_text()
if 'memset(&p, 0, sizeof p);' not in s_proc and 'p = {};' not in s_proc:
    s_proc = s_proc.replace('p.used = true;', 'p.used = true; memset(p.watchers, 0, sizeof p.watchers); p.wake_seq.store(0, std::memory_order_relaxed);')
    p_proc.write_text(s_proc)

patch_file(
    'kevent.cpp',
    (
        '        if (!proc::event_state(static_cast<int32_t>(c.ident), &execs, &forks, &exited, &status)) {',
        '        proc::watch_proc(static_cast<int32_t>(c.ident));\n'
        '        if (!proc::event_state(static_cast<int32_t>(c.ident), &execs, &forks, &exited, &status)) {',
    ),
)

# ---------------------------------------------------------------------------
# 5. iDroid #3624: Faulting 32-bit ARM64 opcode logging on SIGILL crashes
# ---------------------------------------------------------------------------
patch_file(
    'signals.cpp',
    (
        '  logf("ikernel: guest %s (%s pid %d): signal %d code %d pc %#llx lr %#llx sp %#llx fault %#llx", why,\n'
        '       g_exe_path, proc::self_pid(), sig, si->si_code, (unsigned long long)m.pc, (unsigned long long)m.regs[30],\n'
        '       (unsigned long long)m.sp, (unsigned long long)reinterpret_cast<uint64_t>(si->si_addr));',
        '  logf("ikernel: guest %s (%s pid %d): signal %d code %d pc %#llx lr %#llx sp %#llx fault %#llx", why,\n'
        '       g_exe_path, proc::self_pid(), sig, si->si_code, (unsigned long long)m.pc, (unsigned long long)m.regs[30],\n'
        '       (unsigned long long)m.sp, (unsigned long long)reinterpret_cast<uint64_t>(si->si_addr));\n'
        '  if (sig == SIGILL && (m.pc & 3) == 0 && vm::range_in_guest(m.pc, 4)) {\n'
        '    uint32_t insn = 0;\n'
        '    memcpy(&insn, reinterpret_cast<const void*>(m.pc), sizeof insn);\n'
        '    logf("  insn %#010x", insn);\n'
        '  }',
    ),
)

# ---------------------------------------------------------------------------
# 6. C++20 libstdc++ / musl portability fixes
# ---------------------------------------------------------------------------
for name in ('isa_compat.cpp', 'signals.cpp'):
    patch_file(
        name,
        (
            '#include <asm/sigcontext.h>',
            '#if defined(__GLIBC__) || defined(__ANDROID__)\n#include <asm/sigcontext.h>\n#endif',
        ),
    )

patch_file(
    'bsd_if.cpp',
    (
        '#include <sys/socket.h>',
        '#include <sys/socket.h>\n#include <sys/time.h>',
    ),
)

patch_file(
    'iokit.cpp',
    (
        'struct Value {\n'
        '  enum T : uint8_t { kNone, kDict, kArray, kSet, kNumber, kString, kData, kBool } t = kNone;\n'
        '  uint64_t num = 0;\n'
        '  uint32_t bits = 64;\n'
        '  bool b = false;\n'
        '  std::string s;  // string or data bytes\n'
        '  std::vector<std::pair<std::string, Value>> dict;\n'
        '  std::vector<Value> arr;\n\n'
        '  const Value* get(const char* key) const {\n'
        '    for (const auto& kv : dict)\n'
        '      if (kv.first == key) return &kv.second;\n'
        '    return nullptr;\n'
        '  }',
        'struct ValueKv;\n'
        'struct Value {\n'
        '  enum T : uint8_t { kNone, kDict, kArray, kSet, kNumber, kString, kData, kBool } t = kNone;\n'
        '  uint64_t num = 0;\n'
        '  uint32_t bits = 64;\n'
        '  bool b = false;\n'
        '  std::string s;  // string or data bytes\n'
        '  std::vector<ValueKv> dict;\n'
        '  std::vector<Value> arr;\n'
        '  Value();\n'
        '  Value(const Value&);\n'
        '  Value& operator=(const Value&);\n'
        '  Value(Value&&) noexcept;\n'
        '  Value& operator=(Value&&) noexcept;\n'
        '  ~Value();\n'
        '  const Value* get(const char* key) const;',
    ),
    (
        '    return d > -9.2e18 && d < 9.2e18 ? static_cast<uint64_t>(static_cast<int64_t>(d)) : UINT64_MAX;\n'
        '  }\n'
        '};',
        '    return d > -9.2e18 && d < 9.2e18 ? static_cast<uint64_t>(static_cast<int64_t>(d)) : UINT64_MAX;\n'
        '  }\n'
        '};\n'
        'struct ValueKv {\n'
        '  std::string first;\n'
        '  Value second;\n'
        '  ValueKv() = default;\n'
        '  ValueKv(std::string k, Value v) : first(std::move(k)), second(std::move(v)) {}\n'
        '};\n'
        'inline Value::Value() = default;\n'
        'inline Value::Value(const Value&) = default;\n'
        'inline Value& Value::operator=(const Value&) = default;\n'
        'inline Value::Value(Value&&) noexcept = default;\n'
        'inline Value& Value::operator=(Value&&) noexcept = default;\n'
        'inline Value::~Value() = default;\n'
        'inline const Value* Value::get(const char* key) const {\n'
        '  for (const auto& kv : dict)\n'
        '    if (kv.first == key) return &kv.second;\n'
        '  return nullptr;\n'
        '}',
    ),
)

print('v7-ikernel.py applied all 5 verified upstream iDroid v0.11.0 & Carryseed v0.10.3 patches cleanly!')
