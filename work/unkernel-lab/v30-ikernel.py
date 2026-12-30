# SPDX-License-Identifier: GPL-3.0-or-later
"""Tabphone v30. Apply to a fresh post-v29 Carryseed staging tree."""
import os
import sys
from pathlib import Path

kernel = Path(sys.argv[1]) / 'kernel'


def enabled(name, default='1'):
    value = os.environ.get(name, default)
    if value not in ('0', '1'):
        raise ValueError(f'{name} must be 0 or 1')
    return value == '1'


def patch(name, *edits):
    path = kernel / name
    source = path.read_text()
    for old, new in edits:
        if source.count(old) != 1:
            raise ValueError(f'{name}: expected one v29 anchor for {old[:120]!r}')
        source = source.replace(old, new, 1)
    path.write_text(source)


def section(name, begin, end):
    source = (kernel / name).read_text()
    if source.count(begin) != 1 or source.count(end) != 1:
        raise ValueError(f'{name}: ambiguous v29 section {begin!r} .. {end!r}')
    return source[source.index(begin):source.index(end)]


if enabled('V30_IPC_HDR_FAST') and not enabled('V29_IPC_FAST'):
    raise ValueError('V30_IPC_HDR_FAST builds on V29_IPC_FAST=1')
if enabled('V30_SWAP_DIAG', '0') and enabled('V29_HID_DIAG', '0'):
    raise ValueError('V30_SWAP_DIAG and V29_HID_DIAG instrument the same waits: enable one')

if enabled('V30_KQ_NONBLOCK'):
    # Carryseed 6c0e38d7. XNU changes a kqueue's flags although it answers
    # ENOTTY, so keep the guest's view apart from the internal eventfd.
    patch('kevent.h', ('trap::Sys kqueue_create();\n', '''trap::Sys kqueue_create();
// A kqueue's F_GETFL in Darwin notation after updating the masked flags, or -1 if fd is not one.
int queue_flags(int fd, int flags = 0, int mask = 0);
'''))
    patch('kevent.cpp',
          ('#include <sys/eventfd.h>\n', '#include <sys/eventfd.h>\n#include <sys/syscall.h>\n#include <sys/uio.h>\n'),
          ('  int fd;  // the eventfd that stands for this kqueue in the fd table\n',
           '''  int fd;  // the eventfd that stands for this kqueue in the fd table
  int guest_flags;  // F_GETFL, never applied to the internal eventfd
'''),
          ('  while (read(q.fd, &count, sizeof count) < 0 && errno == EINTR) {}\n',
           '''  // A dup is not known as this kqueue here, so the guest can still make the
  // shared eventfd blocking. Waiting on it would hold g_lock forever.
  iovec one{&count, sizeof count};
  long r;
  do r = syscall(SYS_preadv2, q.fd, &one, 1, -1L, -1L, 8 /*RWF_NOWAIT*/);
  while (r < 0 && errno == EINTR);
  if (r < 0 && errno != EAGAIN)  // no RWF_NOWAIT for eventfds before Linux 5.8
    while (read(q.fd, &count, sizeof count) < 0 && errno == EINTR) {}
'''),
          ('    g_kqs[i].fd = fd;\n', '    g_kqs[i].fd = fd;\n    g_kqs[i].guest_flags = d::O_RDWR_;\n'),
          ('// kevent(kq, changelist, nchanges, eventlist, nevents, timeout)\n',
           '''int queue_flags(int fd, int flags, int mask) {
  if (!maybe_kq_fd(fd)) return -1;
  KevHold h;
  const int kq = kq_from_fd(fd);
  if (kq < 0) return -1;
  int& value = g_kqs[kq].guest_flags;
  value = (value & ~mask) | (flags & mask);
  return value;
}

// kevent(kq, changelist, nchanges, eventlist, nevents, timeout)
'''))
    patch('bsd.cpp',
          ('''    case 3: {
      int r = fcntl(fd, F_GETFL);''', '''    case 3: {
      if (int flags = kevent::queue_flags(fd); flags >= 0) return Sys::ok(flags);
      int r = fcntl(fd, F_GETFL);'''),
          ('''    case 4: {
      int cur = fcntl(fd, F_GETFL);''', '''    case 4: {
      if (kevent::queue_flags(fd, static_cast<int>(arg), d::O_NONBLOCK_ | d::O_APPEND_) >= 0)
        return Sys::fail(d::ENOTTY_);
      int cur = fcntl(fd, F_GETFL);'''),
          ('''          memcpy(&on, gp<void>(a[2]), 4);
          int fl = fcntl(fd, F_GETFL);''', '''          memcpy(&on, gp<void>(a[2]), 4);
          if (kevent::queue_flags(fd, on ? d::O_NONBLOCK_ : 0, d::O_NONBLOCK_) >= 0)
            return Sys::fail(d::ENOTTY_);
          int fl = fcntl(fd, F_GETFL);'''))

if enabled('V30_WORKQ_RETIRE'):
    # Carryseed a47ec15f. v28 already retires a worker, but only after its port
    # name is free for another thread, and parking could keep the manager role.
    late_retire = section('threads.cpp', '  if (c.th && c.th->thread_port) {\n    bool was_manager = false;',
                          '  thread_retire();\n  pthread_exit(nullptr);')
    patch('threads.cpp',
          (late_retire, ''),
          ('''trap::Sys bsdthread_terminate(trap::Ctx& c, const uint64_t* a) {
''', '''trap::Sys bsdthread_terminate(trap::Ctx& c, const uint64_t* a) {
  if (c.th) worker_exit(c.th->thread_port);
'''),
          ('// Blocks until start_worker hands this worker a request (w->req).\n',
           '''// g_wq_lock held. The oldest request that may run now.
bool take_pending(Request& out) {
  for (int i = 0; i < g_npending; ++i) {
    if (is_constrained(g_pending[i]) && g_constrained >= max_constrained_workers()) continue;
    out = g_pending[i];
    for (int k = i + 1; k < g_npending; ++k) g_pending[k - 1] = g_pending[k];
    --g_npending;
    return true;
  }
  return false;
}

// g_wq_lock held. Only the running worker itself retires, while its port is still its own.
bool unlink_worker(uint32_t port) {
  if (!port) return false;
  for (int i = 0; i < g_nworkers; ++i) {
    Worker* w = g_workers[i];
    if (w->port != port) continue;
    g_workers[i] = g_workers[--g_nworkers];
    g_workers[g_nworkers] = nullptr;
    if (w->constrained) --g_constrained;
    if (w->is_manager) g_manager_busy.store(false);
    delete w;
    return true;
  }
  return false;
}

// kevent asks for workers with its own lock held, so look there without g_wq_lock.
void request_manager() {
  if (!g_manager_busy.load() && kevent::workq_pending(true)) kevent_request(true);
}

void worker_exit(uint32_t port) {
  {
    Hold h(g_wq_lock);
    if (!unlink_worker(port)) return;
    Request next{};
    if (take_pending(next)) start_worker(next);
  }
  request_manager();
}

// Blocks until start_worker hands this worker a request (w->req).
'''),
          ('''void park_until_request(Worker* w) {
  {
''', '''void park_until_request(Worker* w) {
  if (w->is_manager) {  // an idle manager would keep every later one from starting
    w->is_manager = false;
    w->serving_wl = 0;
    g_manager_busy.store(false);
    request_manager();
  }
  {
'''),
          ('''    for (int i = 0; i < g_npending; ++i) {
      bool c = is_constrained(g_pending[i]);
      if (c && g_constrained >= max_constrained_workers()) continue;
      w->req = g_pending[i];
      for (int k = i + 1; k < g_npending; ++k) g_pending[k - 1] = g_pending[k];
      --g_npending;
      if (c) ++g_constrained;
      w->constrained = c;
      return;
    }
''', '''    if (take_pending(w->req)) {
      w->constrained = is_constrained(w->req);
      if (w->constrained) ++g_constrained;
      return;
    }
'''),
          ('    w->serving_wl = 0;\n    w->is_manager = false;\n    while (true) {',
           '    w->serving_wl = 0;\n    while (true) {'))

if enabled('V30_PTHREAD_OFFSETS'):
    # Carryseed 6f559296 / iDroid #4779. The hint's upper half used to land on
    # the policy and made every default mutex fair-share.
    patch('bsd.cpp', ('''        memcpy(data + 40, &hint, 8);   // stack_addr_hint
        uint32_t policy = 0x100 | 0;   // ulock-based mutexes, first-fit
        memcpy(data + 48, &policy, 4);
''', '''        // _pthread_registration_data is packed: the hint follows mach_thread_self_offset.
        uint32_t policy = 0;           // XNU's default: first-fit on psynch
        memcpy(data + 36, &hint, 8);   // stack_addr_hint
        memcpy(data + 44, &policy, 4);  // mutex_default_policy
'''))

if enabled('V30_METAL_LIFETIME'):
    # Carryseed 7529b86e. f3405dc9 only changes the Mac GPU host; Tabphone's
    # virtual-metal.mjs already keeps a client until its last connection ends.
    display = 'int g_display_fd = -1;\nint g_display_pid = 0;\n'
    note = "// The display's connection to the host: the thread that shows swaps is its only user.\n"
    patch('gpu.cpp',
          (note + display, ''),
          ('int g_plain_pid = 0;\n', 'int g_plain_pid = 0;\n' + note + display),
          ('int dial_once() {\n', '''// Not a guest descriptor: move it out of the guest's range before connect, which may
// block, or a stale guest fd could write into the GPU stream.
int link_socket(int domain, int type) {
  const int fd = socket(domain, type | SOCK_CLOEXEC, 0);
  if (fd < 0 || fd >= fileport::kPrivate) return fd;
  const int high = fcntl(fd, F_DUPFD_CLOEXEC, fileport::kPrivate);
  if (high < 0) return fd;  // a link in the guest's range beats no display
  ::close(fd);
  return high;
}

int dial_once() {
'''),
          ('    int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);', '    int fd = link_socket(AF_VSOCK, SOCK_STREAM);'),
          ('    int fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);', '    int fd = link_socket(AF_INET, SOCK_STREAM);'),
          ('  int fd = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);', '  int fd = link_socket(AF_UNIX, SOCK_SEQPACKET);'),
          # The exec and spawn sweeps stop below the private range, so the
          # child has to drop these or they hold host slots until it exits.
          ('  new (&g_plain_lock) std::mutex();\n', '''  new (&g_plain_lock) std::mutex();
  for (int fd : g_plain) ::close(fd);
  g_plain.clear();
  if (g_display_fd >= 0) ::close(g_display_fd);
  g_display_fd = -1;
'''))

if enabled('V30_GETATTR_FAST'):
    # iDroid a5cd55bf. The walk already looked at the final component.
    patch('path.h',
          ('#include <cstring>\n', '#include <cstring>\n#include <sys/stat.h>\n'),
          ('''int resolve(const char* guest, bool follow_last, char* host_out, char* guest_out = nullptr,
            const char* base_guest = nullptr, bool no_link_anywhere = false);
''', '''// last receives the final component's lstat where the walk made one and it is no link, so
// that the caller need not stat it again; else its st_mode is 0.
int resolve(const char* guest, bool follow_last, char* host_out, char* guest_out = nullptr,
            const char* base_guest = nullptr, bool no_link_anywhere = false,
            struct ::stat* last = nullptr);
'''))
    patch('path.cpp',
          ('''            const char* base, bool no_link_anywhere) {
  // pending:''', '''            const char* base, bool no_link_anywhere, struct ::stat* last_st) {
  if (last_st) last_st->st_mode = 0;
  // pending:'''),
          ('    if (lstat(tmp, &st) != 0 || !S_ISLNK(st.st_mode)) continue;\n',
           '''    if (lstat(tmp, &st) != 0) continue;
    if (!S_ISLNK(st.st_mode)) {
      if (last && last_st) *last_st = st;
      continue;
    }
'''),
          ('''  if (strncmp(out, "/dev/", 5) == 0 && olen < kMax) {
''', '''  if (strncmp(out, "/dev/", 5) == 0 && olen < kMax) {
    if (last_st) last_st->st_mode = 0;  // the walk looked below the root
'''))
    patch('bsd_fs.cpp',
          ('''int at_path(int64_t dirfd, const char* g, bool follow, char* host_out, char* guest_out = nullptr,
            bool no_link_anywhere = false) {''',
           '''int at_path(int64_t dirfd, const char* g, bool follow, char* host_out, char* guest_out = nullptr,
            bool no_link_anywhere = false, struct stat* last = nullptr) {'''),
          ('    return path::resolve(g, follow, host_out, guest_out, nullptr, no_link_anywhere);',
           '    return path::resolve(g, follow, host_out, guest_out, nullptr, no_link_anywhere, last);'),
          ('  return path::resolve(g, follow, host_out, guest_out, base, no_link_anywhere);',
           '  return path::resolve(g, follow, host_out, guest_out, base, no_link_anywhere, last);'),
          ('uint64_t size, uint64_t options, int fd = -1, bool dir_only = false) {',
           'uint64_t size, uint64_t options, int fd = -1, bool dir_only = false,\n'
           '                   const struct stat* known = nullptr) {'),
          ('''  struct stat st;
  int r = fd >= 0 ? fstat(fd, &st) : nofollow ? lstat(host_path, &st) : stat(host_path, &st);
''', '''  struct stat st;
  int r = 0;
  if (fd >= 0) r = fstat(fd, &st);
  else if (known && known->st_mode) st = *known;
  else r = nofollow ? lstat(host_path, &st) : stat(host_path, &st);
'''),
          ('''        } else if (path::resolve(pg, true, ph) == 0) {
          struct stat pst{};
          if (stat(ph, &pst) == 0) {''', '''        } else if (struct stat pst{}; path::resolve(pg, true, ph, nullptr, nullptr, false, &pst) == 0) {
          if (pst.st_mode || stat(ph, &pst) == 0) {'''),
          ('''      if ((e = at_path(isat ? static_cast<int64_t>(a[0]) : d::AT_FDCWD_, gpth, follow, hp,
                       gpath, no_links))) { *out = Sys::fail(e); return true; }
''', '''      struct stat known;
      if ((e = at_path(isat ? static_cast<int64_t>(a[0]) : d::AT_FDCWD_, gpth, follow, hp,
                       gpath, no_links, &known))) { *out = Sys::fail(e); return true; }
'''),
          ('a[isat ? 4 : 3], opts, -1, dir_only);', 'a[isat ? 4 : 3], opts, -1, dir_only, &known);'))

if enabled('V30_IPC_HDR_FAST'):
    patch('ipc.cpp',
          ('''  Port ports[kMaxPorts];
  Task tasks[kMaxTasks];
};
''', '''  Port ports[kMaxPorts];
  Task tasks[kMaxTasks];
  // Free messages of a bare header: the top one's address (48 bits), then their number.
  std::atomic<uint64_t> header_cache;
};
'''),
          ('void destroy_msg(Msg* m);\nvoid enqueue(uint32_t port_id, Msg* m);\n',
           '''constexpr uint64_t kHeaderCacheMax = 256;
constexpr uint64_t kHeaderPtr = (1ull << 48) - 1;

// A zeroed message for a bare header. Called with the IPC tables locked: one popper at a
// time, so a top that is unchanged was never taken and put back (no ABA).
Msg* header_msg() {
  uint64_t old = g->header_cache.load(std::memory_order_acquire);
  while (old) {
    Msg* m = reinterpret_cast<Msg*>(old & kHeaderPtr);
    const uint64_t left = (old >> 48) - 1;
    if (g->header_cache.compare_exchange_weak(old, left << 48 | reinterpret_cast<uint64_t>(m->next),
                                              std::memory_order_acquire)) {
      *m = {};
      return m;
    }
  }
  return shm::make<Msg>();
}

// Any thread, with the tables locked or not. One word holds the list and its length, so a
// process killed here leaves both right.
void free_msg(Msg* m) {
  if (!m->body && !m->descs) {
    uint64_t old = g->header_cache.load(std::memory_order_relaxed);
    while (old >> 48 < kHeaderCacheMax) {
      m->next = reinterpret_cast<Msg*>(old & kHeaderPtr);
      if (g->header_cache.compare_exchange_weak(old, ((old >> 48) + 1) << 48 | reinterpret_cast<uint64_t>(m),
                                                std::memory_order_release, std::memory_order_relaxed))
        return;
    }
  }
  free_body(m);
  shm::free(m);
}

void destroy_msg(Msg* m);
void enqueue(uint32_t port_id, Msg* m);
'''),
          ('''  Msg* m = shm::make<Msg>();
  m->id = 71;''', '''  Msg* m = header_msg();
  m->id = 71;'''),
          ('''  shm::free(m->descs);
  free_body(m);
  shm::free(m);
}''', '''  shm::free(m->descs);
  free_msg(m);
}'''),
          ('''  if (m->descs) shm::free(m->descs);
  free_body(m);
  shm::free(m);
}''', '''  if (m->descs) shm::free(m->descs);
  free_msg(m);
}'''),
          ('  Msg* m = static_cast<Msg*>(shm::alloc(sizeof(Msg) + (small ? size - 24 : 0)));\n',
           '''  Msg* m = !(bits & kComplex) && size <= 24
               ? header_msg()
               : static_cast<Msg*>(shm::alloc(sizeof(Msg) + (small ? size - 24 : 0)));
'''))

if enabled('V30_SWAP_DIAG', '0'):
    # --log frames is the only log class Tabphone turns on.
    patch('gpu.h', ('bool event_wait(uint64_t name, uint64_t value, uint32_t timeout_ms);\n',
                    'bool event_wait(uint64_t name, uint64_t value, uint32_t timeout_ms, uint64_t* now = nullptr);\n'))
    patch('gpu.cpp', ('''bool event_wait(uint64_t name, uint64_t value, uint32_t timeout_ms) {
  return display_call(gpulink::kEventWait, {name, value, timeout_ms}) == 0;''',
                      '''bool event_wait(uint64_t name, uint64_t value, uint32_t timeout_ms, uint64_t* now) {
  return display_call(gpulink::kEventWait, {name, value, timeout_ms}, now) == 0;'''))
    patch('iokit.cpp',
          ('void* show_swaps(void*) {\n', '''// How a display wait ended, or nullptr where it was too short to matter. The host keeps the
// limit by its own clock, so a wait it gave up may look a little shorter here.
const char* swap_wait_verdict(uint64_t waited_ns, bool reached) {
  if (waited_ns <= 50'000'000) return nullptr;
  if (reached) return "reached";
  return waited_ns >= (kSwapWaitMs - 50) * 1'000'000ull ? "TIMED OUT" : "failed";
}

// `kind`: a fused wait's time includes the present in the same round trip.
void note_swap_wait(const Swap& swap, const SwapEvent& e, const char* kind, uint64_t since_ns, bool reached) {
  const uint64_t waited_ns = frames_now_ns() - since_ns;
  const char* verdict = swap_wait_verdict(waited_ns, reached);
  if (!verdict || !log_on(Log::kFrames)) return;
  uint64_t now = 0;
  gpu::event_wait(e.name, 0, 0, &now);  // at once: only asks for the value
  logf("v30 swap-wait: swap %u surface %u %s wait %s after %llu.%03llu ms: event %llu at %llu, needs %llu",
       swap.id, swap.surface, kind, verdict, (unsigned long long)(waited_ns / 1000000),
       (unsigned long long)(waited_ns / 1000 % 1000), (unsigned long long)e.name,
       (unsigned long long)now, (unsigned long long)e.value);
}

bool swap_wait(const Swap& swap, const SwapEvent& e, const char* kind) {
  const uint64_t since_ns = frames_now_ns();
  const bool reached = gpu::event_wait(e.name, e.value, kSwapWaitMs);
  note_swap_wait(swap, e, kind, since_ns, reached);
  return reached;
}

void* show_swaps(void*) {
'''),
          ('        gpu::event_wait(e.name, e.value, kSwapWaitMs);\n      for',
           '        swap_wait(swap, e, "superseded");\n      for'),
          ('      present(swap.id, swap.surface, true, &copied, swap.queued_ns,\n',
           '      const uint64_t since_ns = frames_now_ns();\n'
           '      present(swap.id, swap.surface, true, &copied, swap.queued_ns,\n'),
          ('      if (fused_done && !fused_wait_ok && !swap.waits.empty())\n',
           '      if (fused_done && !swap.waits.empty())\n'
           '        note_swap_wait(swap, swap.waits[0], "fused", since_ns, fused_wait_ok);\n'
           '      if (fused_done && !fused_wait_ok && !swap.waits.empty())\n'),
          ('        if (!gpu::event_wait(e.name, e.value, kSwapWaitMs))\n',
           '        if (!swap_wait(swap, e, "separate"))\n'))

print('Applied v30-ikernel to', kernel.parent)
