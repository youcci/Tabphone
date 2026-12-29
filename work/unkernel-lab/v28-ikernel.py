# SPDX-License-Identifier: GPL-3.0-or-later
"""Tabphone v28 ikernel optimizations & stability fixes layered cleanly on top
of Carryseed 0.3.1 + fast-build + fork-safe + v7/v12/v13/v14/v15-ikernel.

Every group is independently toggleable via environment flags (default 1) for
scientific A/B bisection:
  V28_KQ_OPT=1        Carryseed 0c09db6e7b + iDroid #3983/#4964: drain kqueue
                      eventfd when empty (fixes 5,200/s configd wakeup storm),
                      skip unwatched eventfd writes until poll/select/nested
                      kevent observes the fd, and keep EPOLLONESHOT registrations
                      in bitsets to avoid redundant EPOLL_CTL_DEL/ADD syscalls.
  V28_TIMER_SLEEP=1   Carryseed 9d746861f9 + 7b7de2a65b + f51ae90d32 (PR #28):
                      put every process's timer_main thread to sleep when no
                      timers, busy workloops, or NECP watches exist; re-arm
                      EVFILT_TIMER on EV_ENABLE/EV_DISABLE as XNU does.
  V28_BOOT_DIAG=1     iDroid #5298: publish empty AppleDiagnosticDataAccessReadOnly
                      service so MobileGestalt/backboardd/SpringBoard skip the
                      5-second cold-boot timeout.
  V28_PATH_CACHE=0    (opt-in; default 0) iDroid #5179 Part 1: 1,024-slot iOS
                      system path cache. Disabled by default after bisection
                      showed its 576 KiB per-process BSS adds fork CoW cost
                      under Wasm without beating baseline.
  V28_ULOCK_FAST=1    iDroid #5179 Part 3: fault-safe idroid_guest_load_acq in
                      entry.S + 64-stripe lock-free ulock waiter tracking with
                      512-slot overflow, early mismatch return before futex, and
                      zero-waiter ulock_wake SYS_futex skip.
  V28_PROCMAP=1       Carryseed 831ccf2e0c: Linux 6.11+ PROCMAP_QUERY ioctl in
                      MapsReader (23x faster vm_region on Linux 7.3.4) with
                      automatic text fallback.
  V28_STACK_FASTSVC=1 iDroid #3303 (stack poll/select + negative timeout check) +
                      iDroid #2900 (std::span stack GPU scalars) +
                      Carryseed 1c0f236292 PR #27 (zero-context-save fast-SVC
                      for getppid, getuid, geteuid, getgid, getegid).
  V28_STABILITY=1     iDroid #5263 (256-bucket dynamic psynch mutex slots) +
                      iDroid #5193 (retry make_shareable write fault once, not 2s) +
                      Carryseed d77eb57c51 (futex vm::g_lock + fork locks) +
                      Carryseed e9b5bf2aa3 (KeepErrno across signal dispatch) +
                      Carryseed 08b5d6955c (bounds-checked codesign_parse.h &
                      stop pinning full CS_SuperBlob in RAM) +
                      Carryseed 642f82fe17 (reclaim dead processes' IOSurfaces) +
                      Carryseed acfe553115 (hold_dest/drop_dest NO_SENDERS +
                      forget_kept fixing logd 256 KiB/proc leak) +
                      iDroid #5188 (release workq worker/manager on terminate) +
                      iDroid #4899 (fast-retire superseded evented swaps when
                      not on host display).
  V28_DNS_NET=0       (opt-in; default 0) Carryseed 123a7d317d + 84f465c9e7
                      (DNS 3x retry + ETIMEDOUT + NECP DNSAgent). Disabled by
                      default because advertising DNSAgent + 7s retries slows
                      offline boot and Settings/Today View in offline mode.
"""
import os
import sys
from pathlib import Path

src = Path(sys.argv[1])
kernel = src / 'kernel'


def flag(name: str, default: str = '1') -> bool:
    return os.environ.get(name, default) != '0'


def patch_file(name: str, *edits: tuple[str, str]) -> None:
    p = kernel / name
    s = p.read_text()
    for idx, (old, new) in enumerate(edits):
        cnt = s.count(old)
        assert cnt == 1, f"{name} edit #{idx}: expected 1 match, got {cnt}:\n{old[:240]!r}"
        s = s.replace(old, new, 1)
    p.write_text(s)


applied = []

# ==============================================================================
# 1. V28_KQ_OPT: Kqueue eventfd drain + lazy fd_watched + EPOLLONESHOT bitsets
#    (Carryseed 0c09db6e7b + iDroid #3983 + iDroid #4964)
# ==============================================================================
if flag('V28_KQ_OPT'):
    patch_file(
        'kevent.h',
        (
            'void fd_replaced(int fd);',
            'void fd_replaced(int fd);\n'
            '// Marks a kqueue fd as observed by poll/select/SCM_RIGHTS so its eventfd reflects readiness.\n'
            'void prepare_poll_fd(int fd);',
        ),
    )

    patch_file(
        'kevent.cpp',
        (
            'struct Kq {\n'
            '  bool used;\n'
            '  bool workq;\n'
            '  int fd;  // the eventfd that stands for this kqueue in the fd table',
            'struct Kq {\n'
            '  bool used;\n'
            '  bool workq;\n'
            '  bool fd_watched;   // true once poll/select/nested kevent/SCM_RIGHTS observed this kq fd\n'
            '  bool fd_signaled;  // true while eventfd holds a pending readability wakeup\n'
            '  int fd;  // the eventfd that stands for this kqueue in the fd table',
        ),
        (
            'uint64_t g_sock_connecting[kSockBits / 64];',
            'uint64_t g_sock_connecting[kSockBits / 64];\n'
            'uint64_t g_fd_in_epoll[16];         // non-edge fds registered in g_epoll (g_lock)\n'
            'uint64_t g_fd_disarmed_epoll[16];   // subset disarmed by EPOLLONESHOT (g_lock)\n'
            'std::atomic<uint64_t> g_kq_fd_bits[16];  // live plain kqueue fds < 1024\n'
            'std::atomic<int> g_kq_high_fds{0};',
        ),
        (
            'inline void mark_tracked_fd(int fd) {\n'
            '  if (fd >= 0 && fd < 1024)\n'
            '    g_ever_tracked_fd[fd >> 6].fetch_or(1ull << (fd & 63), std::memory_order_seq_cst);\n'
            '}',
            'inline void mark_tracked_fd(int fd) {\n'
            '  if (fd >= 0 && fd < 1024)\n'
            '    g_ever_tracked_fd[fd >> 6].fetch_or(1ull << (fd & 63), std::memory_order_seq_cst);\n'
            '}\n'
            '\n'
            'inline bool fd_in_epoll(int fd) {\n'
            '  return fd >= 0 && fd < 1024 && (g_fd_in_epoll[fd >> 6] & (1ull << (fd & 63)));\n'
            '}\n'
            'inline void set_fd_in_epoll(int fd, bool on) {\n'
            '  if (fd < 0 || fd >= 1024) return;\n'
            '  uint64_t bit = 1ull << (fd & 63);\n'
            '  if (on) g_fd_in_epoll[fd >> 6] |= bit;\n'
            '  else g_fd_in_epoll[fd >> 6] &= ~bit;\n'
            '}\n'
            'inline bool fd_disarmed_epoll(int fd) {\n'
            '  return fd >= 0 && fd < 1024 && (g_fd_disarmed_epoll[fd >> 6] & (1ull << (fd & 63)));\n'
            '}\n'
            'inline void set_fd_disarmed_epoll(int fd, bool on) {\n'
            '  if (fd < 0 || fd >= 1024) return;\n'
            '  uint64_t bit = 1ull << (fd & 63);\n'
            '  if (on) g_fd_disarmed_epoll[fd >> 6] |= bit;\n'
            '  else g_fd_disarmed_epoll[fd >> 6] &= ~bit;\n'
            '}\n'
            'inline void mark_kq_fd(int fd) {\n'
            '  if (fd >= 0 && fd < 1024)\n'
            '    g_kq_fd_bits[fd >> 6].fetch_or(1ull << (fd & 63), std::memory_order_release);\n'
            '  else if (fd >= 1024)\n'
            '    g_kq_high_fds.fetch_add(1, std::memory_order_release);\n'
            '}\n'
            'inline void unmark_kq_fd(int fd) {\n'
            '  if (fd >= 0 && fd < 1024)\n'
            '    g_kq_fd_bits[fd >> 6].fetch_and(~(1ull << (fd & 63)), std::memory_order_release);\n'
            '  else if (fd >= 1024)\n'
            '    g_kq_high_fds.fetch_sub(1, std::memory_order_release);\n'
            '}\n'
            'inline bool maybe_kq_fd(int fd) {\n'
            '  if (fd < 0) return false;\n'
            '  if (fd < 1024)\n'
            '    return (g_kq_fd_bits[fd >> 6].load(std::memory_order_acquire) & (1ull << (fd & 63))) != 0;\n'
            '  return g_kq_high_fds.load(std::memory_order_acquire) > 0;\n'
            '}\n'
            'int kq_from_fd(int fd);\n'
            'bool kq_has_pending_locked(int kq) {\n'
            '  const Kq& q = g_kqs[kq];\n'
            '  for (uint16_t cur = q.knote_head; cur; cur = g_knotes[cur - 1].kq_next) {\n'
            '    const Knote& k = g_knotes[cur - 1];\n'
            '    if (k.used && k.enabled && k.active) return true;\n'
            '  }\n'
            '  return false;\n'
            '}\n'
            'void watch_kq_fd_locked(int kq) {\n'
            '  Kq& q = g_kqs[kq];\n'
            '  if (q.fd_watched) return;\n'
            '  q.fd_watched = true;\n'
            '  if (q.fd >= 0 && !q.fd_signaled && kq_has_pending_locked(kq)) {\n'
            '    uint64_t one = 1;\n'
            '    while (write(q.fd, &one, sizeof one) < 0 && errno == EINTR) {}\n'
            '    q.fd_signaled = true;\n'
            '  }\n'
            '}\n'
            'void sync_kq_fd_empty_locked(int kq) {\n'
            '  Kq& q = g_kqs[kq];\n'
            '  if (q.fd < 0 || q.workq || !q.fd_signaled) return;\n'
            '  if (kq_has_pending_locked(kq)) return;\n'
            '  uint64_t count = 0;\n'
            '  while (read(q.fd, &count, sizeof count) < 0 && errno == EINTR) {}\n'
            '  q.fd_signaled = false;\n'
            '}',
        ),
        (
            'void signal_kq(int kq) {\n'
            '  Kq& q = g_kqs[kq];\n'
            '  if (q.workq) return;  // activate() asks for the right kind of workqueue thread\n'
            '  q.seq.fetch_add(1, std::memory_order_release);\n'
            '  if (q.waiters.load(std::memory_order_relaxed) > 0) queue_wake(&q.seq, true);\n'
            '  uint64_t one = 1;\n'
            '  if (q.fd >= 0) { ssize_t r = write(q.fd, &one, 8); (void)r; }\n'
            '}',
            'void signal_kq(int kq) {\n'
            '  Kq& q = g_kqs[kq];\n'
            '  if (q.workq) return;  // activate() asks for the right kind of workqueue thread\n'
            '  q.seq.fetch_add(1, std::memory_order_release);\n'
            '  if (q.waiters.load(std::memory_order_relaxed) > 0) queue_wake(&q.seq, true);\n'
            '  if (q.fd >= 0 && q.fd_watched && !q.fd_signaled) {\n'
            '    uint64_t one = 1;\n'
            '    while (write(q.fd, &one, sizeof one) < 0 && errno == EINTR) {}\n'
            '    q.fd_signaled = true;\n'
            '  }\n'
            '}',
        ),
        (
            'void update_epoll(int fd) {\n'
            '  if (g_epoll < 0) return;\n'
            '  epoll_event ev{};\n'
            '  ev.data.fd = fd;\n'
            '  for (int i = 0; i < g_knote_end; ++i) {\n'
            '    auto& k = g_knotes[i];\n'
            '    if (!k.used || k.dying || !k.in_epoll || k.kev.ident != uint64_t(fd)) continue;\n'
            '    ev.events |= epoll_events(k);\n'
            '  }\n'
            '  if (!ev.events) {\n'
            '    epoll_ctl(g_epoll, EPOLL_CTL_DEL, fd, nullptr);\n'
            '    return;\n'
            '  }\n'
            '  ev.events |= EPOLLONESHOT;\n'
            '  if (epoll_ctl(g_epoll, EPOLL_CTL_MOD, fd, &ev) != 0) epoll_ctl(g_epoll, EPOLL_CTL_ADD, fd, &ev);\n'
            '}',
            'void set_epoll_events(int fd, uint32_t events) {\n'
            '  if (g_epoll < 0) return;\n'
            '  if (!events) {\n'
            '    if (fd < 0 || fd >= 1024 || fd_in_epoll(fd)) {\n'
            '      epoll_ctl(g_epoll, EPOLL_CTL_DEL, fd, nullptr);\n'
            '      set_fd_in_epoll(fd, false);\n'
            '      set_fd_disarmed_epoll(fd, false);\n'
            '    }\n'
            '    return;\n'
            '  }\n'
            '  epoll_event ev{};\n'
            '  ev.data.fd = fd;\n'
            '  ev.events = events | EPOLLONESHOT;\n'
            '  set_fd_disarmed_epoll(fd, false);\n'
            '  if (fd_in_epoll(fd)) {\n'
            '    if (epoll_ctl(g_epoll, EPOLL_CTL_MOD, fd, &ev) == 0) return;\n'
            '    if (epoll_ctl(g_epoll, EPOLL_CTL_ADD, fd, &ev) == 0) return;\n'
            '    set_fd_in_epoll(fd, false);\n'
            '  } else {\n'
            '    if (epoll_ctl(g_epoll, EPOLL_CTL_ADD, fd, &ev) == 0 ||\n'
            '        (errno == EEXIST && epoll_ctl(g_epoll, EPOLL_CTL_MOD, fd, &ev) == 0)) {\n'
            '      set_fd_in_epoll(fd, true);\n'
            '    }\n'
            '  }\n'
            '}\n'
            '\n'
            'void update_epoll(int fd) {\n'
            '  if (g_epoll < 0) return;\n'
            '  uint32_t events = 0;\n'
            '  for (int i = 0; i < g_knote_end; ++i) {\n'
            '    auto& k = g_knotes[i];\n'
            '    if (!k.used || k.dying || !k.in_epoll || k.kev.ident != uint64_t(fd)) continue;\n'
            '    events |= epoll_events(k);\n'
            '  }\n'
            '  set_epoll_events(fd, events);\n'
            '}',
        ),
        (
            '        activate(j);\n'
            '      }\n'
            '      update_epoll(fd);\n'
            '    }',
            '        activate(j);\n'
            '      }\n'
            '      uint32_t remaining = 0;\n'
            '      for (int j = 0; j < g_knote_end; ++j) {\n'
            '        const auto& k = g_knotes[j];\n'
            '        if (!k.used || k.dying || !k.in_epoll || k.kev.ident != uint64_t(fd)) continue;\n'
            '        remaining |= epoll_events(k);\n'
            '      }\n'
            '      // EPOLLONESHOT already disarmed fd; keep bitmap-tracked registrations so the next\n'
            '      // re-arm only needs EPOLL_CTL_MOD instead of DEL+ADD.\n'
            '      if (remaining) set_epoll_events(fd, remaining);\n'
            '      else if (fd >= 0 && fd < 1024) set_fd_disarmed_epoll(fd, true);\n'
            '      else set_epoll_events(fd, 0);\n'
            '    }',
        ),
        (
            '  if (k.in_epoll) {\n'
            '    k.in_epoll = false;\n'
            '    update_epoll(static_cast<int>(k.kev.ident));\n'
            '  }\n'
            '  detach_knote(i);\n'
            '}',
            '  const int kq = k.kq;\n'
            '  const int efd = static_cast<int>(k.kev.ident);\n'
            '  if (k.in_epoll) {\n'
            '    k.in_epoll = false;\n'
            '    update_epoll(efd);\n'
            '  } else if ((k.kev.filter == EVFILT_READ || k.kev.filter == EVFILT_WRITE || k.kev.filter == EVFILT_SOCK) &&\n'
            '             k.edge_fd < 0 && fd_disarmed_epoll(efd)) {\n'
            '    update_epoll(efd);\n'
            '  }\n'
            '  detach_knote(i);\n'
            '  if (kq >= 0 && kq < g_kq_end) sync_kq_fd_empty_locked(kq);\n'
            '}',
        ),
        (
            '      case EVFILT_READ:\n'
            '      case EVFILT_WRITE:\n'
            '        mark_tracked_fd(static_cast<int>(c.ident));\n'
            '        if (fcntl(static_cast<int>(c.ident), F_GETFD) < 0) { detach_knote(i); return d::EBADF_; }',
            '      case EVFILT_READ:\n'
            '      case EVFILT_WRITE:\n'
            '        mark_tracked_fd(static_cast<int>(c.ident));\n'
            '        if (int nested = kq_from_fd(static_cast<int>(c.ident)); nested >= 0)\n'
            '          watch_kq_fd_locked(nested);\n'
            '        if (fcntl(static_cast<int>(c.ident), F_GETFD) < 0) { detach_knote(i); return d::EBADF_; }',
        ),
        (
            '  if (c.flags & EV_DISABLE) k.enabled = false;',
            '  if (c.flags & EV_DISABLE) { k.enabled = false; sync_kq_fd_empty_locked(kq); }',
        ),
        (
            '    if (got) { g_knotes[i].delivered++; record(\'E\', kq, out[n]); ++n; }\n'
            '  }\n'
            '  return n;\n'
            '}',
            '    if (got) { g_knotes[i].delivered++; record(\'E\', kq, out[n]); ++n; }\n'
            '  }\n'
            '  // Drain eventfd once no enabled active knote remains (Carryseed 0c09db6e7b / iDroid #3983).\n'
            '  sync_kq_fd_empty_locked(kq);\n'
            '  return n;\n'
            '}',
        ),
        (
            '  int queue = kq_from_fd(fd);\n'
            '  if (queue >= 0) g_kqs[queue].fd = -2;',
            '  int queue = kq_from_fd(fd);\n'
            '  if (queue >= 0) {\n'
            '    unmark_kq_fd(fd);\n'
            '    g_kqs[queue].fd = -2;\n'
            '    g_kqs[queue].fd_watched = false;\n'
            '    g_kqs[queue].fd_signaled = false;\n'
            '  }\n'
            '  if (fd_in_epoll(fd)) set_epoll_events(fd, 0);',
        ),
        (
            '  memset(g_sock_connecting, 0, sizeof g_sock_connecting);',
            '  memset(g_sock_connecting, 0, sizeof g_sock_connecting);\n'
            '  memset(g_fd_in_epoll, 0, sizeof g_fd_in_epoll);\n'
            '  memset(g_fd_disarmed_epoll, 0, sizeof g_fd_disarmed_epoll);\n'
            '  for (auto& w : g_kq_fd_bits) w.store(0, std::memory_order_relaxed);\n'
            '  g_kq_high_fds.store(0, std::memory_order_relaxed);',
        ),
        (
            '    q.used = false;\n'
            '    q.workq = false;\n'
            '    q.fd = -1;',
            '    q.used = false;\n'
            '    q.workq = false;\n'
            '    q.fd_watched = false;\n'
            '    q.fd_signaled = false;\n'
            '    q.fd = -1;',
        ),
        (
            '    g_kqs[i].used = true;\n'
            '    g_kqs[i].workq = false;\n'
            '    g_kqs[i].fd = fd;\n'
            '    g_kqs[i].knote_head = 0;\n'
            '    g_kqs[i].waiters.store(0, std::memory_order_relaxed);\n'
            '    if (i >= g_kq_end) g_kq_end = i + 1;\n'
            '    mark_tracked_fd(fd);',
            '    g_kqs[i].used = true;\n'
            '    g_kqs[i].workq = false;\n'
            '    g_kqs[i].fd_watched = false;\n'
            '    g_kqs[i].fd_signaled = false;\n'
            '    g_kqs[i].fd = fd;\n'
            '    g_kqs[i].knote_head = 0;\n'
            '    g_kqs[i].waiters.store(0, std::memory_order_relaxed);\n'
            '    if (i >= g_kq_end) g_kq_end = i + 1;\n'
            '    mark_tracked_fd(fd);\n'
            '    mark_kq_fd(fd);',
        ),
        (
            'void socket_duplicated(int from, int to) {\n'
            '  if (from == to || g_nwaiting_atomic.load(std::memory_order_acquire) == 0) return;',
            'void socket_duplicated(int from, int to) {\n'
            '  if (from == to) return;\n'
            '  if (maybe_kq_fd(from)) prepare_poll_fd(from);\n'
            '  if (g_nwaiting_atomic.load(std::memory_order_acquire) == 0) return;',
        ),
        (
            'void fd_replaced(int fd) {\n'
            '  if (fd < 0) return;\n'
            '  KevHold h;\n'
            '  forget_socket(fd);\n'
            '  update_epoll(fd);',
            'void prepare_poll_fd(int fd) {\n'
            '  if (!maybe_kq_fd(fd)) return;\n'
            '  KevHold h;\n'
            '  if (int queue = kq_from_fd(fd); queue >= 0) watch_kq_fd_locked(queue);\n'
            '}\n'
            '\n'
            'void fd_replaced(int fd) {\n'
            '  if (fd < 0) return;\n'
            '  KevHold h;\n'
            '  forget_socket(fd);\n'
            '  set_fd_in_epoll(fd, false);\n'
            '  set_fd_disarmed_epoll(fd, false);\n'
            '  update_epoll(fd);',
        ),
    )

    patch_file(
        'bsd_fs.cpp',
        (
            '#include "darwin.h"',
            '#include "darwin.h"\n'
            '#include "kevent.h"',
        ),
    )
    if not flag('V28_STACK_FASTSVC'):
        patch_file(
            'bsd_fs.cpp',
            (
                '      for (auto& f : fds) f.events = static_cast<short>((f.events & 0x3f) | ((f.events & 0xc0) ? POLLIN : 0));',
                '      for (auto& f : fds) {\n'
                '        kevent::prepare_poll_fd(f.fd);\n'
                '        f.events = static_cast<short>((f.events & 0x3f) | ((f.events & 0xc0) ? POLLIN : 0));\n'
                '      }',
            ),
            (
                '        if (ev) fds.push_back({fd, ev, 0});',
                '        if (ev) { kevent::prepare_poll_fd(fd); fds.push_back({fd, ev, 0}); }',
            ),
        )

    patch_file(
        'bsd_net.cpp',
        (
            '      if (torch::is_writable_fd(fd)) return d::EPERM_;\n'
            '      fds.push_back(fd);',
            '      if (torch::is_writable_fd(fd)) return d::EPERM_;\n'
            '      kevent::prepare_poll_fd(fd);\n'
            '      fds.push_back(fd);',
        ),
    )
    applied.append('V28_KQ_OPT')

# ==============================================================================
# 2. V28_TIMER_SLEEP: Sleep timer_main when idle + XNU timer re-arming
#    (Carryseed 9d746861f9 + 7b7de2a65b + f51ae90d32)
# ==============================================================================
if flag('V28_TIMER_SLEEP'):
    patch_file(
        'trap.h',
        (
            'void necp_route_event();\n'
            'void necp_route_tick();',
            'void necp_route_event();\n'
            'bool necp_has_route_watch();\n'
            'void necp_route_tick();',
        ),
    )
    patch_file(
        'bsd_net.cpp',
        (
            '// A network-v4 file can outlive its publisher, e.g. a standalone guest',
            'bool necp_has_route_watch() { return g_has_necp.load(std::memory_order_acquire); }\n\n'
            '// A network-v4 file can outlive its publisher, e.g. a standalone guest',
        ),
    )
    patch_file(
        'kevent.cpp',
        (
            'bool g_threads_started = false;',
            'bool g_threads_started = false;\n'
            'bool g_wl_watch_armed = false;',
        ),
        (
            'uint64_t mono_now_ns() {\n'
            '  struct timespec ts;\n'
            '  clock_gettime(CLOCK_MONOTONIC, &ts);\n'
            '  return static_cast<uint64_t>(ts.tv_sec) * 1000000000ull + static_cast<uint64_t>(ts.tv_nsec);\n'
            '}',
            'uint64_t clock_ns(clockid_t clock) {\n'
            '  struct timespec ts;\n'
            '  clock_gettime(clock, &ts);\n'
            '  return static_cast<uint64_t>(ts.tv_sec) * 1000000000ull + static_cast<uint64_t>(ts.tv_nsec);\n'
            '}\n'
            'uint64_t mono_now_ns() { return clock_ns(CLOCK_MONOTONIC); }\n'
            'bool host_suspends() {\n'
            '  uint64_t mono = clock_ns(CLOCK_MONOTONIC);\n'
            '  uint64_t boot = clock_ns(CLOCK_BOOTTIME);\n'
            '  return boot > mono && boot - mono > 1000000;\n'
            '}',
        ),
        (
            'void signal_kq(int kq);',
            'void signal_kq(int kq);\n'
            'void kick_timers();\n'
            'void arm_wl_watchdog() {\n'
            '  if (g_wl_watch_armed) return;\n'
            '  g_wl_watch_armed = true;\n'
            '  kick_timers();\n'
            '}',
        ),
        (
            '  if (q.wl_id) {\n'
            '    if (!q.servicing && !q.requested && !q.owner) {',
            '  if (q.wl_id) {\n'
            '    arm_wl_watchdog();\n'
            '    if (!q.servicing && !q.requested && !q.owner) {',
        ),
        (
            'uint8_t g_wl_stall[kMaxKqs];\n'
            'void wl_watchdog() {\n'
            '  KevHold h;\n'
            '  // The first deliverable knote of each kqueue, in one pass over the knotes.',
            'uint8_t g_wl_stall[kMaxKqs];\n'
            'bool wl_watchdog() {\n'
            '  KevHold h;\n'
            '  bool busy = false;\n'
            '  // The first deliverable knote of each kqueue, in one pass over the knotes.',
        ),
        (
            '    if (!k.used || !k.wl_id) { g_wl_stall[q] = 0; continue; }\n'
            '    bool stalled = ready[q] >= 0 && !k.requested && !k.servicing && !k.owner && !wl_lock_owner(q);',
            '    if (!k.used || !k.wl_id) { g_wl_stall[q] = 0; continue; }\n'
            '    busy |= ready[q] >= 0 || k.requested || k.servicing || k.owner;\n'
            '    bool stalled = ready[q] >= 0 && !k.requested && !k.servicing && !k.owner && !wl_lock_owner(q);',
        ),
        (
            '    k.requested = true;\n'
            '    threads::workloop_request(k.wl_id, k.wl_qos);\n'
            '  }\n'
            '}\n'
            '\n'
            'void* timer_main(void*) {\n'
            '  uint64_t watchdog_at = 0;\n'
            '  uint64_t network_at = 0;\n'
            '  while (true) {\n'
            '    uint32_t seq = g_timer_seq.load(std::memory_order_acquire);\n'
            '    uint64_t next = UINT64_MAX;\n'
            '    {\n'
            '      KevHold h;\n'
            '      uint64_t now = commpage::absolute_time();\n'
            '      for (int t = 0; t < g_ntimer_knotes; ++t) {\n'
            '        int i = g_timer_knotes[t];\n'
            '        Knote& k = g_knotes[i];\n'
            '        if (!k.used || k.kev.filter != EVFILT_TIMER || !k.deadline) continue;\n'
            '        if (k.deadline <= now) {\n'
            '          if (k.interval) {\n'
            '            uint64_t missed = (now - k.deadline) / k.interval + 1;\n'
            '            k.fired += static_cast<int64_t>(missed);\n'
            '            k.deadline += missed * k.interval;\n'
            '          } else {\n'
            '            k.fired += 1;\n'
            '            k.deadline = 0;\n'
            '          }\n'
            '          activate(i);\n'
            '        }\n'
            '        if (k.deadline && k.deadline < next) next = k.deadline;\n'
            '      }\n'
            '      g_timer_next_deadline = next;\n'
            '      // Record the host CLOCK_MONOTONIC wake bound inside g_lock (capped by the 1s watchdog)\n'
            '      // so timer_set() catches suspend drift where CNTVCT_EL0 outruns CLOCK_MONOTONIC.\n'
            '      uint64_t wait_ns = next > now ? abs_to_ns(next - now) : 0;\n'
            '      if (wait_ns > 1000000000ull) wait_ns = 1000000000ull;\n'
            '      g_timer_wake_mono_ns = saturating_add(mono_now_ns(), wait_ns);\n'
            '    }\n'
            '    // The watchdog runs once a second (this loop also turns whenever a timer is set).\n'
            '    {\n'
            '      uint64_t now = commpage::absolute_time(), sec = ns_to_abs(1000000000ull);\n'
            '      if (now >= network_at) {\n'
            '        trap::necp_route_tick();\n'
            '        network_at = now + 3 * sec;\n'
            '      }\n'
            '      if (now >= watchdog_at) {\n'
            '        wl_watchdog();\n'
            '        watchdog_at = commpage::absolute_time() + sec;\n'
            '      }\n'
            '      if (next == UINT64_MAX || next > watchdog_at) next = watchdog_at;\n'
            '    }\n'
            '    struct timespec ts, *tp = nullptr;\n'
            '    if (next != UINT64_MAX) {\n'
            '      uint64_t now = commpage::absolute_time();\n'
            '      uint64_t ns = next > now ? abs_to_ns(next - now) : 0;\n'
            '      ts = {static_cast<time_t>(ns / 1000000000), static_cast<long>(ns % 1000000000)};\n'
            '      tp = &ts;\n'
            '    }\n'
            '    futex_call(&g_timer_seq, FUTEX_WAIT_PRIVATE, static_cast<int>(seq), tp);\n'
            '  }\n'
            '  return nullptr;\n'
            '}',
            '    k.requested = true;\n'
            '    threads::workloop_request(k.wl_id, k.wl_qos);\n'
            '  }\n'
            '  if (!busy) g_wl_watch_armed = false;\n'
            '  return busy;\n'
            '}\n'
            '\n'
            'void* timer_main(void*) {\n'
            '  uint64_t watchdog_at = 0;\n'
            '  uint64_t network_at = 0;\n'
            '  while (true) {\n'
            '    uint32_t seq = g_timer_seq.load(std::memory_order_acquire);\n'
            '    const uint64_t sec = ns_to_abs(1000000000ull);\n'
            '    uint64_t now = commpage::absolute_time();\n'
            '    if (!trap::necp_has_route_watch()) {\n'
            '      network_at = 0;\n'
            '    } else if (now >= network_at) {\n'
            '      trap::necp_route_tick();\n'
            '      network_at = now + 3 * sec;\n'
            '    }\n'
            '    if (watchdog_at && now >= watchdog_at) watchdog_at = wl_watchdog() ? now + sec : 0;\n'
            '    uint64_t next = UINT64_MAX, wait_ns = UINT64_MAX;\n'
            '    {\n'
            '      KevHold h;\n'
            '      now = commpage::absolute_time();\n'
            '      if (g_wl_watch_armed && !watchdog_at) watchdog_at = now + sec;\n'
            '      for (int t = 0; t < g_ntimer_knotes; ++t) {\n'
            '        int i = g_timer_knotes[t];\n'
            '        Knote& k = g_knotes[i];\n'
            '        if (!k.used || k.kev.filter != EVFILT_TIMER || !k.deadline) continue;\n'
            '        if (!k.enabled && k.fired) continue;\n'
            '        if (k.deadline <= now) {\n'
            '          if (k.interval) {\n'
            '            uint64_t missed = (now - k.deadline) / k.interval + 1;\n'
            '            k.fired += static_cast<int64_t>(missed);\n'
            '            k.deadline += missed * k.interval;\n'
            '          } else {\n'
            '            k.fired += 1;\n'
            '            k.deadline = 0;\n'
            '          }\n'
            '          activate(i);\n'
            '          if (!k.enabled) continue;\n'
            '        }\n'
            '        if (k.deadline && k.deadline < next) next = k.deadline;\n'
            '      }\n'
            '      g_timer_next_deadline = next;\n'
            '      const bool timers = next != UINT64_MAX;\n'
            '      if (watchdog_at && watchdog_at < next) next = watchdog_at;\n'
            '      if (network_at && network_at < next) next = network_at;\n'
            '      if (next != UINT64_MAX) wait_ns = next > now ? abs_to_ns(next - now) : 0;\n'
            '      if (timers && wait_ns > 1000000000ull && host_suspends()) wait_ns = 1000000000ull;\n'
            '      g_timer_wake_mono_ns = saturating_add(mono_now_ns(), wait_ns);\n'
            '    }\n'
            '    struct timespec ts, *tp = nullptr;\n'
            '    if (wait_ns != UINT64_MAX) {\n'
            '      ts = {static_cast<time_t>(wait_ns / 1000000000), static_cast<long>(wait_ns % 1000000000)};\n'
            '      tp = &ts;\n'
            '    }\n'
            '    futex_call(&g_timer_seq, FUTEX_WAIT_PRIVATE, static_cast<int>(seq), tp);\n'
            '  }\n'
            '  return nullptr;\n'
            '}',
        ),
        (
            '    if (c.filter == EVFILT_TIMER) {\n'
            '      k.kev.fflags = c.fflags;\n'
            '      k.kev.data = c.data;\n'
            '      timer_set(k);\n'
            '    }\n'
            '  }',
            '  }\n'
            '  // XNU (filt_timertouch): any change of a timer knote (including EV_ENABLE/EV_DISABLE)\n'
            '  // re-arms the timer from the change\'s data/fflags and drops an undelivered fire.\n'
            '  if (c.filter == EVFILT_TIMER) {\n'
            '    k.kev.fflags = c.fflags;\n'
            '    k.kev.data = c.data;\n'
            '    k.active = false;\n'
            '    timer_set(k);\n'
            '  }',
        ),
        (
            '      q.owner = (q.servicing && q.servicer == owner) ? 0 : owner;\n'
            '    }',
            '      q.owner = (q.servicing && q.servicer == owner) ? 0 : owner;\n'
            '      if (q.owner) arm_wl_watchdog();\n'
            '    }',
        ),
        (
            '  q.servicing = n > 0;\n'
            '  q.servicer = n > 0 ? thread : 0;',
            '  q.servicing = n > 0;\n'
            '  q.servicer = n > 0 ? thread : 0;\n'
            '  if (q.servicing) arm_wl_watchdog();',
        ),
        (
            '  g_threads_started = false;\n'
            '}\n'
            '\n'
            'bool watch_network(int fd) {\n'
            '  KevHold h;\n'
            '  start_threads();',
            '  g_threads_started = false;\n'
            '  g_wl_watch_armed = false;\n'
            '}\n'
            '\n'
            'bool watch_network(int fd) {\n'
            '  KevHold h;\n'
            '  start_threads();\n'
            '  kick_timers();',
        ),
    )
    applied.append('V28_TIMER_SLEEP')

# ==============================================================================
# 3. V28_BOOT_DIAG: Publish AppleDiagnosticDataAccessReadOnly (5s cold boot fix)
#    (iDroid #5298)
# ==============================================================================
if flag('V28_BOOT_DIAG'):
    patch_file(
        'iokit.cpp',
        (
            '  // Publish alongside the virtual services even for previously prepared registries.\n'
            '  if (!identity::mac()) {',
            '  // iDroid #5298: MobileGestalt queries AppleDiagnosticDataAccessReadOnly during boot\n'
            '  // for display brightness calibration and stalls up to 5 seconds if absent.\n'
            '  if (!identity::mac()) {\n'
            '    Node diag;\n'
            '    diag.name = diag.cls = "AppleDiagnosticDataAccessReadOnly";\n'
            '    diag.chain = {"AppleDiagnosticDataAccessReadOnly", "IOService", "IORegistryEntry", "OSObject"};\n'
            '    diag.props.dict.emplace_back("IOClass", str("AppleDiagnosticDataAccessReadOnly"));\n'
            '    publish(std::move(diag));\n'
            '  }\n'
            '  // Publish alongside the virtual services even for previously prepared registries.\n'
            '  if (!identity::mac()) {',
        ),
    )
    applied.append('V28_BOOT_DIAG')

# ==============================================================================
# 4. V28_PATH_CACHE: iOS system path cache + shared-arena generation counter
#    (iDroid #5179 Part 1)
# ==============================================================================
if flag('V28_PATH_CACHE', '0'):
    patch_file(
        'path.h',
        (
            '#include <cstddef>\n'
            '#include <cstring>',
            '#include <atomic>\n'
            '#include <cstddef>\n'
            '#include <cstring>',
        ),
        (
            'void set_root(const char* host_root);\n'
            'const char* root();\n'
            'size_t root_len();',
            'void set_root(const char* host_root);\n'
            'const char* root();\n'
            'size_t root_len();\n'
            'void init_shared_cache_gen(std::atomic<uint32_t>* shared_gen);\n'
            'void invalidate_sys_cache();\n'
            'void maybe_invalidate_sys_cache_host(const char* host_path);',
        ),
    )
    patch_file(
        'path.cpp',
        (
            'bool to_host(const char* guest, char* host) {\n'
            '  size_t n = strlen(guest);\n'
            '  if (g_root_len + n + 1 > kMax) return false;\n'
            '  memcpy(host, g_root, g_root_len);\n'
            '  memcpy(host + g_root_len, guest, n + 1);\n'
            '  return true;\n'
            '}\n'
            '\n'
            '}  // namespace',
            'bool to_host(const char* guest, char* host) {\n'
            '  size_t n = strlen(guest);\n'
            '  if (g_root_len + n + 1 > kMax) return false;\n'
            '  memcpy(host, g_root, g_root_len);\n'
            '  memcpy(host + g_root_len, guest, n + 1);\n'
            '  return true;\n'
            '}\n'
            '\n'
            '// iDroid #5179: direct-mapped per-process component cache for immutable iOS system\n'
            '// prefixes (/System outside Caches/Volumes, /usr outside /usr/local, /bin, /sbin),\n'
            '// backed by a cross-process generation counter invalidated on guest mutations.\n'
            'constexpr size_t kSysCacheSlots = 1024;\n'
            'struct alignas(64) SysCacheSlot {\n'
            '  std::atomic_flag busy = ATOMIC_FLAG_INIT;\n'
            '  bool valid{false};\n'
            '  uint8_t kind{0};  // 1 = non-symlink (dir/reg), 2 = symlink\n'
            '  uint16_t klen{0};\n'
            '  uint16_t tlen{0};\n'
            '  uint32_t gen{0};\n'
            '  uint64_t hash{0};\n'
            '  char key[256];\n'
            '  char target[256];\n'
            '};\n'
            'SysCacheSlot g_sys_cache[kSysCacheSlots];\n'
            'std::atomic<uint32_t> g_local_sys_cache_gen{1};\n'
            'std::atomic<uint32_t>* g_sys_cache_gen = &g_local_sys_cache_gen;\n'
            '\n'
            'inline uint32_t current_sys_cache_gen() {\n'
            '  return g_sys_cache_gen->load(std::memory_order_acquire);\n'
            '}\n'
            '\n'
            'uint64_t fnv1a(const char* s, size_t n) {\n'
            '  uint64_t h = 14695981039346656037ull;\n'
            '  for (size_t i = 0; i < n; ++i) {\n'
            '    h ^= static_cast<unsigned char>(s[i]);\n'
            '    h *= 1099511628211ull;\n'
            '  }\n'
            '  return h;\n'
            '}\n'
            '\n'
            'bool has_prefix(const char* s, size_t len, const char* p, size_t plen) {\n'
            '  return len >= plen && memcmp(s, p, plen) == 0 && (len == plen || s[plen] == \'/\');\n'
            '}\n'
            '\n'
            'bool is_cacheable_system_prefix(const char* guest, size_t len) {\n'
            '  if (len < 4 || len >= 256 || guest[0] != \'/\') return false;\n'
            '  if (has_prefix(guest, len, "/System", 7)) {\n'
            '    if (has_prefix(guest, len, "/System/Library/Caches", 22)) return false;\n'
            '    if (has_prefix(guest, len, "/System/Volumes", 15)) return false;\n'
            '    return true;\n'
            '  }\n'
            '  if (has_prefix(guest, len, "/usr", 4)) {\n'
            '    if (has_prefix(guest, len, "/usr/local", 10)) return false;\n'
            '    return true;\n'
            '  }\n'
            '  return has_prefix(guest, len, "/bin", 4) || has_prefix(guest, len, "/sbin", 5);\n'
            '}\n'
            '\n'
            'bool sys_cache_lookup(const char* key, size_t klen, uint64_t h, uint32_t gen,\n'
            '                      uint8_t* kind_out, char* target_out, size_t* tlen_out) {\n'
            '  SysCacheSlot& slot = g_sys_cache[h & (kSysCacheSlots - 1)];\n'
            '  if (slot.busy.test_and_set(std::memory_order_acquire)) return false;\n'
            '  bool hit = false;\n'
            '  if (slot.valid && slot.gen == gen && slot.hash == h && slot.klen == klen &&\n'
            '      memcmp(slot.key, key, klen) == 0) {\n'
            '    if (slot.kind == 1) {\n'
            '      *kind_out = 1;\n'
            '      hit = true;\n'
            '    } else if (slot.kind == 2 && slot.tlen < kMax) {\n'
            '      *kind_out = 2;\n'
            '      memcpy(target_out, slot.target, slot.tlen + 1);\n'
            '      *tlen_out = slot.tlen;\n'
            '      hit = true;\n'
            '    }\n'
            '  }\n'
            '  slot.busy.clear(std::memory_order_release);\n'
            '  return hit;\n'
            '}\n'
            '\n'
            'void sys_cache_insert(const char* key, size_t klen, uint64_t h, uint32_t gen,\n'
            '                      uint8_t kind, const char* target, size_t tlen) {\n'
            '  if (klen >= 256 || (kind == 2 && tlen >= 256)) return;\n'
            '  SysCacheSlot& slot = g_sys_cache[h & (kSysCacheSlots - 1)];\n'
            '  if (slot.busy.test_and_set(std::memory_order_acquire)) return;\n'
            '  slot.valid = false;\n'
            '  slot.gen = gen;\n'
            '  slot.hash = h;\n'
            '  slot.klen = static_cast<uint16_t>(klen);\n'
            '  slot.kind = kind;\n'
            '  memcpy(slot.key, key, klen);\n'
            '  slot.key[klen] = 0;\n'
            '  if (kind == 2) {\n'
            '    slot.tlen = static_cast<uint16_t>(tlen);\n'
            '    memcpy(slot.target, target, tlen);\n'
            '    slot.target[tlen] = 0;\n'
            '  } else {\n'
            '    slot.tlen = 0;\n'
            '  }\n'
            '  slot.valid = true;\n'
            '  slot.busy.clear(std::memory_order_release);\n'
            '}\n'
            '\n'
            '}  // namespace',
        ),
        (
            '  if (!g_shm[0]) snprintf(g_shm, sizeof g_shm, "%s/../.ikernel-shm", g_root);\n'
            '}',
            '  if (!g_shm[0]) snprintf(g_shm, sizeof g_shm, "%s/../.ikernel-shm", g_root);\n'
            '  for (SysCacheSlot& slot : g_sys_cache) slot.valid = false;\n'
            '  invalidate_sys_cache();\n'
            '}\n'
            '\n'
            'void init_shared_cache_gen(std::atomic<uint32_t>* shared_gen) {\n'
            '  if (!shared_gen) return;\n'
            '  uint32_t zero = 0;\n'
            '  shared_gen->compare_exchange_strong(zero, 1u, std::memory_order_acq_rel, std::memory_order_acquire);\n'
            '  g_sys_cache_gen = shared_gen;\n'
            '}\n'
            '\n'
            'void invalidate_sys_cache() {\n'
            '  uint32_t next = g_sys_cache_gen->fetch_add(1, std::memory_order_acq_rel) + 1;\n'
            '  if (next == 0) g_sys_cache_gen->fetch_add(1, std::memory_order_acq_rel);\n'
            '}\n'
            '\n'
            'void maybe_invalidate_sys_cache_host(const char* host_path) {\n'
            '  if (!host_path || g_root_len == 0) return;\n'
            '  if (strncmp(host_path, g_root, g_root_len) != 0) return;\n'
            '  const char* guest = host_path + g_root_len;\n'
            '  if (guest[0] != \'/\') return;\n'
            '  if (is_cacheable_system_prefix(guest, strlen(guest))) invalidate_sys_cache();\n'
            '}',
        ),
        (
            '    if (last && !follow_last) break;\n'
            '    if (!to_host(out, tmp)) return darwin::ENAMETOOLONG_;\n'
            '    struct stat st;\n'
            '    if (lstat(tmp, &st) != 0 || !S_ISLNK(st.st_mode)) continue;\n'
            '    // A lookup that may not pass through a link at all stops at the first one it meets in\n'
            '    // the middle of the path, the way XNU\'s namei answers FSOPT_NOFOLLOW_ANY. A path\n'
            '    // under "/.nofollow/" (that prefix taken off above) passes through none: that is\n'
            '    // XNU\'s own rule (vfs_lookup.c), and the one main\'s resolver keeps as well.\n'
            '    if (prefixed || no_link_anywhere || ++links > 32) return darwin::ELOOP_;\n'
            '    ssize_t ln = readlink(tmp, link, sizeof link - 1);\n'
            '    if (ln <= 0) continue;\n'
            '    link[ln] = 0;',
            '    if (last && !follow_last) break;\n'
            '    const bool cacheable = !prefixed && !no_link_anywhere && is_cacheable_system_prefix(out, olen);\n'
            '    uint64_t ch = 0;\n'
            '    uint32_t cgen = 0;\n'
            '    ssize_t ln = 0;\n'
            '    if (cacheable) {\n'
            '      ch = fnv1a(out, olen);\n'
            '      cgen = current_sys_cache_gen();\n'
            '      uint8_t ckind = 0;\n'
            '      size_t clen = 0;\n'
            '      if (sys_cache_lookup(out, olen, ch, cgen, &ckind, link, &clen)) {\n'
            '        if (ckind == 1) continue;\n'
            '        if (ckind == 2) {\n'
            '          ln = static_cast<ssize_t>(clen);\n'
            '          goto follow_link;\n'
            '        }\n'
            '      }\n'
            '    }\n'
            '    if (!to_host(out, tmp)) return darwin::ENAMETOOLONG_;\n'
            '    struct stat st;\n'
            '    if (lstat(tmp, &st) != 0) continue;\n'
            '    if (!S_ISLNK(st.st_mode)) {\n'
            '      if (cacheable && (S_ISDIR(st.st_mode) || S_ISREG(st.st_mode)))\n'
            '        sys_cache_insert(out, olen, ch, cgen, 1, nullptr, 0);\n'
            '      continue;\n'
            '    }\n'
            '    if (prefixed || no_link_anywhere) return darwin::ELOOP_;\n'
            '    ln = readlink(tmp, link, sizeof link - 1);\n'
            '    if (ln <= 0) continue;\n'
            '    link[ln] = 0;\n'
            '    if (cacheable) sys_cache_insert(out, olen, ch, cgen, 2, link, static_cast<size_t>(ln));\n'
            '  follow_link:\n'
            '    if (prefixed || no_link_anywhere || ++links > 32) return darwin::ELOOP_;',
        ),
    )
    patch_file(
        'main.cpp',
        (
            '  shm::init();',
            '  shm::init();\n'
            '  path::init_shared_cache_gen(shm::make<std::atomic<uint32_t>>());',
        ),
    )
    patch_file(
        'bsd_fs.cpp',
        (
            '      ILOG(kLoad, "rmdir %s by pid %d", hp, proc::self_pid());\n'
            '      *out = host(rmdir(hp));\n'
            '      return true;',
            '      ILOG(kLoad, "rmdir %s by pid %d", hp, proc::self_pid());\n'
            '      *out = host(rmdir(hp));\n'
            '      if (!out->err) path::maybe_invalidate_sys_cache_host(hp);\n'
            '      return true;',
        ),
        (
            '      *out = host(rmd ? rmdir(hp) : path::unlink_file(hp));\n'
            '      return true;',
            '      *out = host(rmd ? rmdir(hp) : path::unlink_file(hp));\n'
            '      if (!out->err) path::maybe_invalidate_sys_cache_host(hp);\n'
            '      return true;',
        ),
        (
            '      *out = host(lf ? syscall(SYS_renameat2, AT_FDCWD, hp, AT_FDCWD, hp2, lf) : rename(hp, hp2));\n'
            '      return true;',
            '      *out = host(lf ? syscall(SYS_renameat2, AT_FDCWD, hp, AT_FDCWD, hp2, lf) : rename(hp, hp2));\n'
            '      if (!out->err) {\n'
            '        path::maybe_invalidate_sys_cache_host(hp);\n'
            '        path::maybe_invalidate_sys_cache_host(hp2);\n'
            '      }\n'
            '      return true;',
        ),
        (
            '      *out = host(symlink(gstr(target), hp));\n'
            '      return true;',
            '      *out = host(symlink(gstr(target), hp));\n'
            '      if (!out->err) path::maybe_invalidate_sys_cache_host(hp);\n'
            '      return true;',
        ),
        (
            '      if (link(hp, hp2) == 0) *out = Sys::ok();\n'
            '      else {\n'
            '        e = path::link_fallback(hp, hp2, errno);\n'
            '        *out = e ? Sys::fail(d::err(e)) : Sys::ok();\n'
            '      }\n'
            '      return true;',
            '      if (link(hp, hp2) == 0) *out = Sys::ok();\n'
            '      else {\n'
            '        e = path::link_fallback(hp, hp2, errno);\n'
            '        *out = e ? Sys::fail(d::err(e)) : Sys::ok();\n'
            '      }\n'
            '      if (!out->err) path::maybe_invalidate_sys_cache_host(hp2);\n'
            '      return true;',
        ),
    )
    applied.append('V28_PATH_CACHE')

# ==============================================================================
# 5. V28_ULOCK_FAST: Sharded 64-stripe ulock + fault-safe load_acq + fast paths
#    (iDroid #5179 Part 3)
# ==============================================================================
if flag('V28_ULOCK_FAST'):
    patch_file(
        'entry.S',
        (
            '    .globl idroid_guest_store32\n'
            '    .type idroid_guest_store32, %function\n'
            'idroid_guest_word_fault_lo:\n'
            'idroid_guest_store32:',
            '    .globl idroid_guest_load_acq\n'
            '    .globl idroid_guest_store32\n'
            '    .type idroid_guest_load_acq, %function\n'
            'idroid_guest_word_fault_lo:\n'
            '// int idroid_guest_load_acq(const void* addr, uint64_t* out, size_t size)\n'
            '// Fault-contained 4- or 8-byte acquire load from guest memory. Returns 0 on success, -1 on fault.\n'
            'idroid_guest_load_acq:\n'
            '    cmp x2, #8\n'
            '    b.eq 1f\n'
            '    ldar w3, [x0]\n'
            '    str x3, [x1]\n'
            '    mov w0, #0\n'
            '    ret\n'
            '1:  ldar x3, [x0]\n'
            '    str x3, [x1]\n'
            '    mov w0, #0\n'
            '    ret\n'
            '    .size idroid_guest_load_acq, .-idroid_guest_load_acq\n'
            '\n'
            '    .type idroid_guest_store32, %function\n'
            'idroid_guest_store32:',
        ),
    )
    patch_file(
        'bsd.cpp',
        (
            '#include "kevent.h"',
            '#include "kevent.h"\n'
            '#include "lock.h"\n'
            '\n'
            'extern "C" int idroid_guest_load_acq(const void* addr, uint64_t* out, size_t size);',
        ),
        (
            'struct UlockWaiters {\n'
            '  uint64_t addr;\n'
            '  int32_t n;\n'
            '};\n'
            'constexpr int kUlockSlots = 512;\n'
            'UlockWaiters g_ulock_waiters[kUlockSlots];\n'
            'std::atomic<int> g_ulock_waiters_lock{0};',
            'struct UlockWaiterSlot {\n'
            '  uint64_t addr;\n'
            '  int32_t n;\n'
            '};\n'
            'constexpr size_t kUlockStripes = 64;\n'
            'constexpr size_t kUlockStripeSlots = 16;\n'
            'constexpr size_t kUlockOverflowSlots = 512;\n'
            'struct alignas(64) UlockStripe {\n'
            '  Lock lock;\n'
            '  std::atomic<uint32_t> total{0};\n'
            '  UlockWaiterSlot slots[kUlockStripeSlots]{};\n'
            '};\n'
            'UlockStripe g_ulock_stripes[kUlockStripes];\n'
            'Lock g_ulock_overflow_lock;\n'
            'std::atomic<uint32_t> g_ulock_overflow_total{0};\n'
            'UlockWaiterSlot g_ulock_overflow[kUlockOverflowSlots];\n'
            '\n'
            'inline UlockStripe& ulock_stripe(uint64_t addr) {\n'
            '  return g_ulock_stripes[(static_cast<uint32_t>(addr >> 2) * 0x9e3779b1u) >> 26];\n'
            '}',
        ),
        (
            '  for (auto& w : g_ulock_waiters) w = {0, 0};\n'
            '  g_ulock_waiters_lock.store(0);',
            '  for (auto& s : g_ulock_stripes) {\n'
            '    new (&s.lock) Lock();\n'
            '    s.total.store(0, std::memory_order_relaxed);\n'
            '    for (auto& w : s.slots) w = {0, 0};\n'
            '  }\n'
            '  new (&g_ulock_overflow_lock) Lock();\n'
            '  g_ulock_overflow_total.store(0, std::memory_order_relaxed);\n'
            '  for (auto& w : g_ulock_overflow) w = {0, 0};',
        ),
        (
            'void ulock_waiters_lock() {\n'
            '  while (g_ulock_waiters_lock.exchange(1, std::memory_order_acquire)) sched_yield();\n'
            '}\n'
            'void ulock_waiters_unlock() { g_ulock_waiters_lock.store(0, std::memory_order_release); }\n'
            '\n'
            'void ulock_waiter_enter(uint64_t addr) {\n'
            '  ulock_waiters_lock();\n'
            '  int free_slot = -1;\n'
            '  for (int i = 0; i < kUlockSlots; ++i) {\n'
            '    if (g_ulock_waiters[i].n > 0 && g_ulock_waiters[i].addr == addr) {\n'
            '      ++g_ulock_waiters[i].n;\n'
            '      ulock_waiters_unlock();\n'
            '      return;\n'
            '    }\n'
            '    if (free_slot < 0 && g_ulock_waiters[i].n == 0) free_slot = i;\n'
            '  }\n'
            '  if (free_slot >= 0) g_ulock_waiters[free_slot] = {addr, 1};\n'
            '  ulock_waiters_unlock();\n'
            '}\n'
            '\n'
            '// Leaves and returns the waiters that remain.\n'
            'int ulock_waiter_leave(uint64_t addr) {\n'
            '  ulock_waiters_lock();\n'
            '  int left = 0;\n'
            '  for (auto& w : g_ulock_waiters)\n'
            '    if (w.n > 0 && w.addr == addr) {\n'
            '      left = --w.n;\n'
            '      break;\n'
            '    }\n'
            '  ulock_waiters_unlock();\n'
            '  return left;\n'
            '}\n'
            '\n'
            'Sys do_ulock_wait(uint32_t op, uint64_t addr, uint64_t value, uint64_t timeout_ns) {\n'
            '  uint32_t type = op & 0xFF;\n'
            '  bool shared = ulock_shared(type);\n'
            '  if (!vm::range_in_guest(addr, ulock_64(type) ? 8 : 4)) return ulock_result(op, d::EFAULT_);\n'
            '  if (ulock_64(type)) {\n'
            '    uint64_t cur;\n'
            '    memcpy(&cur, gp<uint8_t>(addr), 8);\n'
            '    if (cur != value) return ulock_result(op, 0);\n'
            '  }\n'
            '  struct timespec ts, *tp = nullptr;\n'
            '  if (timeout_ns) {\n'
            '    ts.tv_sec = static_cast<time_t>(timeout_ns / 1000000000ull);\n'
            '    ts.tv_nsec = static_cast<long>(timeout_ns % 1000000000ull);\n'
            '    tp = &ts;\n'
            '  }\n'
            '  // Unfair locks report the waiters that remain (process-private ones are counted here;\n'
            '  // a shared one across processes reports one, which costs at most a needless wake).\n'
            '  bool unfair = type == 2 || type == 4;\n'
            '  if (type == 2) ulock_waiter_enter(addr);\n'
            '  long r = syscall(SYS_futex, addr, shared ? FUTEX_WAIT : FUTEX_WAIT_PRIVATE,\n'
            '                   static_cast<uint32_t>(value), tp, 0, 0);\n'
            '  int err = r < 0 ? errno : 0;\n'
            '  uint64_t left = type == 2 ? static_cast<uint64_t>(ulock_waiter_leave(addr)) : 1;\n'
            '  if (err == ETIMEDOUT) return ulock_result(op, d::ETIMEDOUT_);\n'
            '  if (err == EINTR) return ulock_result(op, d::EINTR_);\n'
            '  if (err && err != EAGAIN) return ulock_result(op, d::err(err));\n'
            '  return unfair ? Sys::ok(left) : ulock_result(op, 0);  // EAGAIN: the value changed\n'
            '}\n'
            '\n'
            'Sys do_ulock_wake(uint32_t op, uint64_t addr) {\n'
            '  uint32_t type = op & 0xFF;\n'
            '  bool shared = ulock_shared(type);\n'
            '  bool all = op & 0x100;  // ULF_WAKE_ALL\n'
            '  long r = syscall(SYS_futex, addr, shared ? FUTEX_WAKE : FUTEX_WAKE_PRIVATE, all ? 0x7fffffff : 1, 0, 0, 0);\n'
            '  if (r < 0) return ulock_result(op, d::err(errno));\n'
            '  if (r == 0) return ulock_result(op, d::ENOENT_);\n'
            '  return ulock_result(op, 0);\n'
            '}',
            'int32_t ulock_waiter_count(uint64_t addr) {\n'
            '  UlockStripe& s = ulock_stripe(addr);\n'
            '  if (s.total.load(std::memory_order_acquire) == 0) return 0;\n'
            '  Hold h(s.lock);\n'
            '  for (const auto& w : s.slots)\n'
            '    if (w.n > 0 && w.addr == addr) return w.n;\n'
            '  if (g_ulock_overflow_total.load(std::memory_order_acquire) > 0) {\n'
            '    Hold oh(g_ulock_overflow_lock);\n'
            '    for (const auto& w : g_ulock_overflow)\n'
            '      if (w.n > 0 && w.addr == addr) return w.n;\n'
            '  }\n'
            '  return 0;\n'
            '}\n'
            '\n'
            'void ulock_waiter_enter(uint64_t addr) {\n'
            '  UlockStripe& s = ulock_stripe(addr);\n'
            '  Hold h(s.lock);\n'
            '  int free_slot = -1;\n'
            '  for (size_t i = 0; i < kUlockStripeSlots; ++i) {\n'
            '    if (s.slots[i].n > 0 && s.slots[i].addr == addr) {\n'
            '      ++s.slots[i].n;\n'
            '      s.total.fetch_add(1, std::memory_order_seq_cst);\n'
            '      return;\n'
            '    }\n'
            '    if (free_slot < 0 && s.slots[i].n == 0) free_slot = static_cast<int>(i);\n'
            '  }\n'
            '  if (free_slot < 0 || g_ulock_overflow_total.load(std::memory_order_acquire) > 0) {\n'
            '    Hold oh(g_ulock_overflow_lock);\n'
            '    int ov_free = -1;\n'
            '    for (size_t i = 0; i < kUlockOverflowSlots; ++i) {\n'
            '      if (g_ulock_overflow[i].n > 0 && g_ulock_overflow[i].addr == addr) {\n'
            '        ++g_ulock_overflow[i].n;\n'
            '        g_ulock_overflow_total.fetch_add(1, std::memory_order_release);\n'
            '        s.total.fetch_add(1, std::memory_order_seq_cst);\n'
            '        return;\n'
            '      }\n'
            '      if (ov_free < 0 && g_ulock_overflow[i].n == 0) ov_free = static_cast<int>(i);\n'
            '    }\n'
            '    if (free_slot < 0) {\n'
            '      if (ov_free >= 0) {\n'
            '        g_ulock_overflow[ov_free] = {addr, 1};\n'
            '        g_ulock_overflow_total.fetch_add(1, std::memory_order_release);\n'
            '      }\n'
            '      s.total.fetch_add(1, std::memory_order_seq_cst);\n'
            '      return;\n'
            '    }\n'
            '  }\n'
            '  s.slots[free_slot] = {addr, 1};\n'
            '  s.total.fetch_add(1, std::memory_order_seq_cst);\n'
            '}\n'
            '\n'
            'int32_t ulock_waiter_leave(uint64_t addr) {\n'
            '  UlockStripe& s = ulock_stripe(addr);\n'
            '  Hold h(s.lock);\n'
            '  for (auto& w : s.slots)\n'
            '    if (w.n > 0 && w.addr == addr) {\n'
            '      int32_t left = --w.n;\n'
            '      s.total.fetch_sub(1, std::memory_order_acq_rel);\n'
            '      return left;\n'
            '    }\n'
            '  int32_t left = 0;\n'
            '  if (g_ulock_overflow_total.load(std::memory_order_acquire) > 0) {\n'
            '    Hold oh(g_ulock_overflow_lock);\n'
            '    for (auto& w : g_ulock_overflow)\n'
            '      if (w.n > 0 && w.addr == addr) {\n'
            '        left = --w.n;\n'
            '        g_ulock_overflow_total.fetch_sub(1, std::memory_order_acq_rel);\n'
            '        break;\n'
            '      }\n'
            '  }\n'
            '  s.total.fetch_sub(1, std::memory_order_acq_rel);\n'
            '  return left;\n'
            '}\n'
            '\n'
            'Sys do_ulock_wait(uint32_t op, uint64_t addr, uint64_t value, uint64_t timeout_ns) {\n'
            '  uint32_t type = op & 0xFF;\n'
            '  bool shared = ulock_shared(type);\n'
            '  bool is64 = ulock_64(type);\n'
            '  bool unfair = type == 2 || type == 4;\n'
            '  if (!vm::range_in_guest(addr, is64 ? 8 : 4)) return ulock_result(op, d::EFAULT_);\n'
            '  if (addr & 3) return ulock_result(op, d::EINVAL_);\n'
            '  if (is64) {\n'
            '    uint64_t cur = 0;\n'
            '    const bool ok = ((addr & 7) == 0)\n'
            '                        ? (idroid_guest_load_acq(reinterpret_cast<const void*>(addr), &cur, 8) == 0)\n'
            '                        : copy_in(&cur, addr, 8);\n'
            '    if (!ok) return ulock_result(op, d::EFAULT_);\n'
            '    if (cur != value) return ulock_result(op, 0);\n'
            '  } else {\n'
            '    uint64_t cur64 = 0;\n'
            '    if (idroid_guest_load_acq(reinterpret_cast<const void*>(addr), &cur64, 4) != 0)\n'
            '      return ulock_result(op, d::EFAULT_);\n'
            '    if (static_cast<uint32_t>(cur64) != static_cast<uint32_t>(value)) {\n'
            '      uint64_t left = type == 2 ? static_cast<uint64_t>(ulock_waiter_count(addr)) : 1;\n'
            '      return unfair ? Sys::ok(left) : ulock_result(op, 0);\n'
            '    }\n'
            '  }\n'
            '  struct timespec ts, *tp = nullptr;\n'
            '  if (timeout_ns) {\n'
            '    ts.tv_sec = static_cast<time_t>(timeout_ns / 1000000000ull);\n'
            '    ts.tv_nsec = static_cast<long>(timeout_ns % 1000000000ull);\n'
            '    tp = &ts;\n'
            '  }\n'
            '  if (type == 2) ulock_waiter_enter(addr);\n'
            '  int err = 0;\n'
            '  bool did_futex = true;\n'
            '  if (type == 2) {\n'
            '    uint64_t cur64 = 0;\n'
            '    if (idroid_guest_load_acq(reinterpret_cast<const void*>(addr), &cur64, 4) != 0) {\n'
            '      ulock_waiter_leave(addr);\n'
            '      return ulock_result(op, d::EFAULT_);\n'
            '    }\n'
            '    if (static_cast<uint32_t>(cur64) != static_cast<uint32_t>(value)) {\n'
            '      did_futex = false;\n'
            '      err = EAGAIN;\n'
            '    }\n'
            '  }\n'
            '  if (did_futex) {\n'
            '    long r = syscall(SYS_futex, addr, shared ? FUTEX_WAIT : FUTEX_WAIT_PRIVATE,\n'
            '                     static_cast<uint32_t>(value), tp, 0, 0);\n'
            '    err = r < 0 ? errno : 0;\n'
            '  }\n'
            '  uint64_t left = type == 2 ? static_cast<uint64_t>(ulock_waiter_leave(addr)) : 1;\n'
            '  if (err == ETIMEDOUT) return ulock_result(op, d::ETIMEDOUT_);\n'
            '  if (err == EINTR) return ulock_result(op, d::EINTR_);\n'
            '  if (err && err != EAGAIN) return ulock_result(op, d::err(err));\n'
            '  return unfair ? Sys::ok(left) : ulock_result(op, 0);\n'
            '}\n'
            '\n'
            'Sys do_ulock_wake(uint32_t op, uint64_t addr) {\n'
            '  uint32_t type = op & 0xFF;\n'
            '  bool shared = ulock_shared(type);\n'
            '  bool all = op & 0x100;  // ULF_WAKE_ALL\n'
            '  if (type == 2) {\n'
            '    if (!vm::range_in_guest(addr, 4)) return ulock_result(op, d::EFAULT_);\n'
            '    if (addr & 3) return ulock_result(op, d::EINVAL_);\n'
            '    std::atomic_thread_fence(std::memory_order_seq_cst);\n'
            '    if (ulock_stripe(addr).total.load(std::memory_order_relaxed) == 0)\n'
            '      return ulock_result(op, d::ENOENT_);\n'
            '  }\n'
            '  long r = syscall(SYS_futex, addr, shared ? FUTEX_WAKE : FUTEX_WAKE_PRIVATE, all ? 0x7fffffff : 1, 0, 0, 0);\n'
            '  if (r < 0) return ulock_result(op, d::err(errno));\n'
            '  if (r == 0) return ulock_result(op, d::ENOENT_);\n'
            '  return ulock_result(op, 0);\n'
            '}',
        ),
    )
    applied.append('V28_ULOCK_FAST')

# ==============================================================================
# 6. V28_PROCMAP: Linux 6.11+ PROCMAP_QUERY ioctl in MapsReader (23x faster)
#    (Carryseed 831ccf2e0c)
# ==============================================================================
if flag('V28_PROCMAP'):
    patch_file(
        'maps_reader.h',
        (
            '#pragma once\n'
            '#include <cstddef>\n'
            '#include <cstdint>\n'
            '#include <cstring>',
            '#pragma once\n'
            '#include <errno.h>\n'
            '#include <sys/ioctl.h>\n'
            '\n'
            '#include <cstddef>\n'
            '#include <cstdint>\n'
            '#include <cstring>\n'
            '\n'
            '#ifndef PROCMAP_QUERY\n'
            'struct procmap_query {\n'
            '  uint64_t size, query_flags, query_addr;\n'
            '  uint64_t vma_start, vma_end, vma_flags, vma_page_size, vma_offset, inode;\n'
            '  uint32_t dev_major, dev_minor, vma_name_size, build_id_size;\n'
            '  uint64_t vma_name_addr, build_id_addr;\n'
            '};\n'
            '#define PROCMAP_QUERY _IOWR(\'f\', 17, struct procmap_query)\n'
            '#define PROCMAP_QUERY_VMA_SHARED 0x08\n'
            '#define PROCMAP_QUERY_COVERING_OR_NEXT_VMA 0x10\n'
            '#endif',
        ),
        (
            '  uint64_t lo = 0, hi = 0, offset = 0;',
            '  // Linux 6.11+ PROCMAP_QUERY ioctl: 1 found, 0 none, -1 unsupported (fall back to text).\n'
            '  int query(int fd) {\n'
            '    uint64_t addr = at_ > glo_ ? at_ : glo_;\n'
            '    for (;;) {\n'
            '      procmap_query q{};\n'
            '      q.size = sizeof q;\n'
            '      q.query_flags = PROCMAP_QUERY_COVERING_OR_NEXT_VMA;\n'
            '      q.query_addr = addr;\n'
            '      if (ioctl(fd, PROCMAP_QUERY, &q) != 0) return errno == ENOENT ? 0 : -1;\n'
            '      if (q.vma_start >= ghi_) return 0;\n'
            '      if (q.vma_end <= addr) return -1;\n'
            '      if (!(q.vma_flags & 7)) {\n'
            '        addr = q.vma_end;\n'
            '        continue;\n'
            '      }\n'
            '      lo = q.vma_start < glo_ ? glo_ : q.vma_start;\n'
            '      hi = q.vma_end;\n'
            '      prot = static_cast<int>(q.vma_flags & 7);\n'
            '      shared = (q.vma_flags & PROCMAP_QUERY_VMA_SHARED) != 0;\n'
            '      offset = q.vma_offset;\n'
            '      return 1;\n'
            '    }\n'
            '  }\n'
            '\n'
            '  uint64_t lo = 0, hi = 0, offset = 0;',
        ),
    )
    patch_file(
        'memobj.cpp',
        (
            '  MapsReader reader(at, vm::kGuestLo, vm::guest_hi());\n'
            '  bool found = false;\n'
            '  for (ssize_t got; !found && (got = read(fd, g_maps_chunk, sizeof g_maps_chunk)) > 0;)\n'
            '    found = reader.take(g_maps_chunk, static_cast<size_t>(got));',
            '  MapsReader reader(at, vm::kGuestLo, vm::guest_hi());\n'
            '  const int asked = reader.query(fd);\n'
            '  bool found = asked == 1;\n'
            '  if (asked < 0)\n'
            '    for (ssize_t got; !found && (got = read(fd, g_maps_chunk, sizeof g_maps_chunk)) > 0;)\n'
            '      found = reader.take(g_maps_chunk, static_cast<size_t>(got));',
        ),
    )
    patch_file(
        'mig.cpp',
        (
            '          memobj::MapsReader reader(want, vm::kGuestLo, vm::guest_hi());\n'
            '          static thread_local char text[1 << 16];\n'
            '          for (;;) {',
            '          memobj::MapsReader reader(want, vm::kGuestLo, vm::guest_hi());\n'
            '          static thread_local char text[1 << 16];\n'
            '          if (const int asked = reader.query(fd); asked >= 0) {\n'
            '            if (asked) lo = reader.lo, hi = reader.hi, off = reader.offset, prot = reader.prot, shared = reader.shared;\n'
            '          } else for (;;) {',
        ),
    )
    applied.append('V28_PROCMAP')

# ==============================================================================
# 7. V28_STACK_FASTSVC: Stack poll/select + std::span GPU args + fast-SVC creds
#    (iDroid #3303 + iDroid #2900 + Carryseed 1c0f236292 PR #27)
# ==============================================================================
if flag('V28_STACK_FASTSVC'):
    # 7a. Stack poll/select + prepare_poll_fd + negative select timeout check (iDroid #3303 + #4964)
    poll_prep = '        kevent::prepare_poll_fd(fds[i].fd);\n' if flag('V28_KQ_OPT') else ''
    sel_prep = '          kevent::prepare_poll_fd(fd);\n' if flag('V28_KQ_OPT') else ''
    patch_file(
        'bsd_fs.cpp',
        (
            '      struct pollfd* gfds = gp<struct pollfd>(a[0]);\n'
            '      std::vector<struct pollfd> fds(gfds, gfds + nfds);\n'
            '      for (auto& f : fds) f.events = static_cast<short>((f.events & 0x3f) | ((f.events & 0xc0) ? POLLIN : 0));\n'
            '      int r = poll(fds.data(), nfds, static_cast<int>(a[2]));',
            '      struct pollfd* gfds = gp<struct pollfd>(a[0]);\n'
            '      struct pollfd stack_fds[64];\n'
            '      std::vector<struct pollfd> heap_fds;\n'
            '      struct pollfd* fds = stack_fds;\n'
            '      if (nfds > 64) {\n'
            '        heap_fds.resize(nfds);\n'
            '        fds = heap_fds.data();\n'
            '      }\n'
            '      for (uint32_t i = 0; i < nfds; ++i) {\n'
            '        fds[i] = gfds[i];\n'
            + poll_prep +
            '        fds[i].events = static_cast<short>((fds[i].events & 0x3f) | ((fds[i].events & 0xc0) ? POLLIN : 0));\n'
            '      }\n'
            '      int r = poll(fds, nfds, static_cast<int>(a[2]));',
        ),
        (
            '      static const short kEv[3] = {POLLIN, POLLOUT, POLLPRI};\n'
            '      std::vector<struct pollfd> fds;\n'
            '      for (int fd = 0; fd < nd; ++fd) {\n'
            '        short ev = 0;\n'
            '        for (int k = 0; k < 3; ++k)\n'
            '          if (sets[k] && (sets[k][fd / 8] >> (fd % 8) & 1)) ev |= kEv[k];\n'
            '        if (ev) fds.push_back({fd, ev, 0});\n'
            '      }\n'
            '      int timeout = -1;\n'
            '      if (a[4]) {\n'
            '        int64_t sec;\n'
            '        memcpy(&sec, gp<uint8_t>(a[4]), 8);\n'
            '        int64_t sub = 0;\n'
            '        if (ps) memcpy(&sub, gp<uint8_t>(a[4]) + 8, 8);\n'
            '        else { int32_t us; memcpy(&us, gp<uint8_t>(a[4]) + 8, 4); sub = int64_t{us} * 1000; }\n'
            '        int64_t ms = sec * 1000 + (sub + 999999) / 1000000;\n'
            '        timeout = ms > INT32_MAX ? INT32_MAX : static_cast<int>(ms);\n'
            '      }\n'
            '      int r = poll(fds.data(), fds.size(), timeout);\n'
            '      if (r < 0) { *out = Sys::fail(d::err(errno)); return true; }\n'
            '      for (int k = 0; k < 3; ++k)\n'
            '        if (sets[k]) memset(sets[k], 0, (static_cast<size_t>(nd) + 31) / 32 * 4);\n'
            '      int ready = 0;\n'
            '      for (auto& f : fds) {',
            '      int timeout = -1;\n'
            '      if (a[4]) {\n'
            '        int64_t sec;\n'
            '        memcpy(&sec, gp<uint8_t>(a[4]), 8);\n'
            '        int64_t sub = 0;\n'
            '        if (ps) memcpy(&sub, gp<uint8_t>(a[4]) + 8, 8);\n'
            '        else { int32_t us; memcpy(&us, gp<uint8_t>(a[4]) + 8, 4); sub = int64_t{us} * 1000; }\n'
            '        if (sec < 0 || sub < 0 || sub >= 1000000000ll) { *out = Sys::fail(d::EINVAL_); return true; }\n'
            '        if (sec > INT32_MAX / 1000) {\n'
            '          timeout = INT32_MAX;\n'
            '        } else {\n'
            '          int64_t ms = sec * 1000 + (sub + 999999) / 1000000;\n'
            '          timeout = ms > INT32_MAX ? INT32_MAX : static_cast<int>(ms);\n'
            '        }\n'
            '      }\n'
            '      static const short kEv[3] = {POLLIN, POLLOUT, POLLPRI};\n'
            '      struct pollfd stack_fds[64];\n'
            '      std::vector<struct pollfd> heap_fds;\n'
            '      uint32_t nfds = 0;\n'
            '      auto push_fd = [&](int fd, short ev) {\n'
            '        if (nfds < 64 && heap_fds.empty()) {\n'
            '          stack_fds[nfds++] = {fd, ev, 0};\n'
            '        } else {\n'
            '          if (heap_fds.empty()) heap_fds.assign(stack_fds, stack_fds + nfds);\n'
            '          heap_fds.push_back({fd, ev, 0});\n'
            '          ++nfds;\n'
            '        }\n'
            '      };\n'
            '      for (int fd = 0; fd < nd; ++fd) {\n'
            '        short ev = 0;\n'
            '        for (int k = 0; k < 3; ++k)\n'
            '          if (sets[k] && (sets[k][fd / 8] >> (fd % 8) & 1)) ev |= kEv[k];\n'
            '        if (ev) {\n'
            + sel_prep +
            '          push_fd(fd, ev);\n'
            '        }\n'
            '      }\n'
            '      struct pollfd* fds = heap_fds.empty() ? stack_fds : heap_fds.data();\n'
            '      int r = poll(fds, nfds, timeout);\n'
            '      if (r < 0) { *out = Sys::fail(d::err(errno)); return true; }\n'
            '      for (int k = 0; k < 3; ++k)\n'
            '        if (sets[k]) memset(sets[k], 0, (static_cast<size_t>(nd) + 31) / 32 * 4);\n'
            '      int ready = 0;\n'
            '      for (uint32_t i = 0; i < nfds; ++i) {\n'
            '        auto& f = fds[i];',
        ),
    )

    # 7b. Stack-allocated std::span GPU scalars in gpu.h / gpu.cpp / iokit.cpp (iDroid #2900)
    patch_file(
        'gpu.h',
        (
            '#include <cstdint>\n'
            '#include <string>\n'
            '#include <vector>',
            '#include <cstdint>\n'
            '#include <span>\n'
            '#include <string>\n'
            '#include <vector>',
        ),
        (
            'int32_t method(uint32_t type, uint32_t selector, const std::vector<uint64_t>& in,\n'
            '               const std::string& struct_in, uint64_t struct_out_max, std::vector<uint64_t>& out,\n'
            '               std::vector<uint8_t>& struct_out);',
            'int32_t method(uint32_t type, uint32_t selector, std::span<const uint64_t> in,\n'
            '               const std::string& struct_in, uint64_t struct_out_max, std::span<uint64_t> out,\n'
            '               std::vector<uint8_t>& struct_out);',
        ),
        (
            'int32_t event_method(uint64_t name, uint32_t selector, const std::vector<uint64_t>& in,\n'
            '                     std::vector<uint64_t>& out);',
            'int32_t event_method(uint64_t name, uint32_t selector, std::span<const uint64_t> in,\n'
            '                     std::span<uint64_t> out);',
        ),
    )
    patch_file(
        'gpu.cpp',
        (
            'int32_t host_method_raw(uint32_t selector, const std::vector<uint64_t>& in, const std::string& struct_in,\n'
            '                        uint64_t struct_out_max, std::vector<uint64_t>& out,\n'
            '                        std::vector<uint8_t>& struct_out, gpulink::Op op = gpulink::kMethod);\n'
            '\n'
            'int32_t host_method(uint32_t selector, const std::vector<uint64_t>& in, const std::string& struct_in,\n'
            '                    uint64_t struct_out_max, std::vector<uint64_t>& out,\n'
            '                    std::vector<uint8_t>& struct_out, gpulink::Op op = gpulink::kMethod) {',
            'int32_t host_method_raw(uint32_t selector, std::span<const uint64_t> in, const std::string& struct_in,\n'
            '                        uint64_t struct_out_max, std::span<uint64_t> out,\n'
            '                        std::vector<uint8_t>& struct_out, gpulink::Op op = gpulink::kMethod);\n'
            '\n'
            'int32_t host_method(uint32_t selector, std::span<const uint64_t> in, const std::string& struct_in,\n'
            '                    uint64_t struct_out_max, std::span<uint64_t> out,\n'
            '                    std::vector<uint8_t>& struct_out, gpulink::Op op = gpulink::kMethod) {',
        ),
        (
            '  if (!to_flush.empty()) {\n'
            '    std::vector<uint64_t> fout(1, 0);\n'
            '    std::vector<uint8_t> fso;\n'
            '    host_method_raw(5, {}, to_flush, 0, fout, fso, gpulink::kMethod);\n'
            '    release_inflight();\n'
            '  }\n'
            '  if (piggy_ctrl) {\n'
            '    const uint64_t blen = to_piggy.size();\n'
            '    to_piggy.append(struct_in);\n'
            '    const int32_t rc = host_method_raw(selector, {blen}, to_piggy, struct_out_max, out, struct_out, op);\n'
            '    release_inflight();\n'
            '    return rc;\n'
            '  }',
            '  if (!to_flush.empty()) {\n'
            '    uint64_t fout[1] = {0};\n'
            '    std::vector<uint8_t> fso;\n'
            '    host_method_raw(5, {}, to_flush, 0, fout, fso, gpulink::kMethod);\n'
            '    release_inflight();\n'
            '  }\n'
            '  if (piggy_ctrl) {\n'
            '    const uint64_t blen[1] = {to_piggy.size()};\n'
            '    to_piggy.append(struct_in);\n'
            '    const int32_t rc = host_method_raw(selector, blen, to_piggy, struct_out_max, out, struct_out, op);\n'
            '    release_inflight();\n'
            '    return rc;\n'
            '  }',
        ),
        (
            'int32_t host_method_raw(uint32_t selector, const std::vector<uint64_t>& in, const std::string& struct_in,\n'
            '                        uint64_t struct_out_max, std::vector<uint64_t>& out,\n'
            '                        std::vector<uint8_t>& struct_out, gpulink::Op op) {',
            'int32_t host_method_raw(uint32_t selector, std::span<const uint64_t> in, const std::string& struct_in,\n'
            '                        uint64_t struct_out_max, std::span<uint64_t> out,\n'
            '                        std::vector<uint8_t>& struct_out, gpulink::Op op) {',
        ),
        (
            '    std::vector<uint64_t> more(in);\n'
            '    more.push_back(at);\n'
            '    more.push_back(length);',
            '    const uint64_t more[] = {in[0], in[1], in[2], in[3], in[4], in[5], at, length};',
        ),
        (
            'int32_t method(uint32_t type, uint32_t selector, const std::vector<uint64_t>& in,\n'
            '               const std::string& struct_in, uint64_t struct_out_max, std::vector<uint64_t>& out,\n'
            '               std::vector<uint8_t>& struct_out) {',
            'int32_t method(uint32_t type, uint32_t selector, std::span<const uint64_t> in,\n'
            '               const std::string& struct_in, uint64_t struct_out_max, std::span<uint64_t> out,\n'
            '               std::vector<uint8_t>& struct_out) {',
        ),
        (
            'int32_t event_method(uint64_t name, uint32_t selector, const std::vector<uint64_t>& in,\n'
            '                     std::vector<uint64_t>& out) {',
            'int32_t event_method(uint64_t name, uint32_t selector, std::span<const uint64_t> in,\n'
            '                     std::span<uint64_t> out) {',
        ),
        (
            '  return host_method(0, {name, in[0], in[1], in[2]}, std::string(), 0, out, none,\n'
            '                     exporting ? gpulink::kEventExport : gpulink::kEventImport);',
            '  const uint64_t args[] = {name, in[0], in[1], in[2]};\n'
            '  return host_method(0, args, std::string(), 0, out, none,\n'
            '                     exporting ? gpulink::kEventExport : gpulink::kEventImport);',
        ),
    )
    patch_file(
        'iokit.cpp',
        (
            '#include <new>\n'
            '#include <string>',
            '#include <new>\n'
            '#include <span>\n'
            '#include <string>',
        ),
        (
            '  std::vector<uint64_t> scalars() {\n'
            '    uint32_t n = u32();\n'
            '    std::vector<uint64_t> v(n);\n'
            '    if (n) memcpy(v.data(), p_, n * 8ull);\n'
            '    p_ += n * 8ull;\n'
            '    return v;\n'
            '  }',
            '  void scalars_into(std::span<uint64_t> values) {\n'
            '    if (!values.empty()) memcpy(values.data(), p_, values.size_bytes());\n'
            '    p_ += values.size_bytes();\n'
            '  }',
        ),
        (
            '      uint32_t selector = rd.u32();\n'
            '      std::vector<uint64_t> scalars = rd.scalars();',
            '      uint32_t selector = rd.u32();\n'
            '      const uint32_t input_count = rd.u32();\n'
            '      const bool gpu_client = !event_port && rq.kobj_data < g_conns.size() &&\n'
            '                              g_conns[rq.kobj_data].type != kHidFastPathClientType &&\n'
            '                              conforms(g_nodes[g_conns[rq.kobj_data].node], gpu::kServiceClass);\n'
            '      uint64_t words[gpulink::kScalars];\n'
            '      std::vector<uint64_t> scalars;\n'
            '      const bool local_scalars = (event_port || gpu_client) && input_count <= gpulink::kScalars;\n'
            '      if (!local_scalars) scalars.resize(input_count);\n'
            '      std::span<uint64_t> inputs(local_scalars ? words : scalars.data(), input_count);\n'
            '      rd.scalars_into(inputs);',
        ),
        (
            '      if (event_port) {\n'
            '        if (scalar_out > 16) scalar_out = 16;\n'
            '        std::vector<uint64_t> oscal(scalar_out);\n'
            '        int32_t r = gpu::event_method(rq.kobj_data & ~gpu::kEventPortTag, selector, scalars, oscal);',
            '      if (event_port) {\n'
            '        if (scalar_out > gpulink::kScalars) scalar_out = gpulink::kScalars;\n'
            '        uint64_t result[gpulink::kScalars] = {};\n'
            '        std::span<uint64_t> oscal(result, scalar_out);\n'
            '        int32_t r = gpu::event_method(rq.kobj_data & ~gpu::kEventPortTag, selector, inputs, oscal);',
        ),
        (
            '        logf("IOConnectCall %s type %u selector %u (in %zu/%zu, out %u/%u/%llu)", cls.c_str(), cn.type,\n'
            '             selector, scalars.size(), inband.size(), scalar_out, inband_out, (unsigned long long)ool_out);\n'
            '      }\n'
            '      if (inband_out > 4096) inband_out = 4096;\n'
            '      if (scalar_out > 16) scalar_out = 16;\n'
            '      std::vector<uint8_t> obytes(inband_out);\n'
            '      std::vector<uint64_t> oscal(scalar_out);',
            '        logf("IOConnectCall %s type %u selector %u (in %zu/%zu, out %u/%u/%llu)", cls.c_str(), cn.type,\n'
            '             selector, inputs.size(), inband.size(), scalar_out, inband_out, (unsigned long long)ool_out);\n'
            '      }\n'
            '      if (inband_out > 4096) inband_out = 4096;\n'
            '      if (scalar_out > gpulink::kScalars) scalar_out = gpulink::kScalars;\n'
            '      if (gpu_client) {\n'
            '        uint64_t result[gpulink::kScalars] = {};\n'
            '        std::span<uint64_t> oscal(result, scalar_out);\n'
            '        std::vector<uint8_t> so;\n'
            '        int32_t r = gpu::method(cn.type, selector, inputs, inband, ool_addr && ool_out ? ool_out : inband_out,\n'
            '                                oscal, so);\n'
            '        if (r) {\n'
            '          ILOG(kMissing, "GPU client %#x method %u -> %#x", cn.type, selector, r);\n'
            '          out.ret = r;\n'
            '          return true;\n'
            '        }\n'
            '        if (ool_addr && ool_out) {\n'
            '          if (so.size() > ool_out || !vm::range_in_guest(ool_addr, so.size())) {\n'
            '            out.ret = kIOReturnBadArgument;\n'
            '            return true;\n'
            '          }\n'
            '          memcpy(reinterpret_cast<void*>(ool_addr), so.data(), so.size());\n'
            '          ool_written = so.size();\n'
            '          inband_out = 0;\n'
            '        } else {\n'
            '          inband_out = static_cast<uint32_t>(so.size());\n'
            '        }\n'
            '        out.inband(inband_out ? so.data() : nullptr, inband_out);\n'
            '        out.u32(scalar_out);\n'
            '        for (uint32_t k = 0; k < scalar_out; ++k) out.u64(oscal[k]);\n'
            '        out.u64(ool_written);\n'
            '        return true;\n'
            '      }\n'
            '      std::vector<uint8_t> obytes(inband_out);\n'
            '      std::vector<uint64_t> oscal(scalar_out);',
        ),
        (
            '      } else if (conforms(g_nodes[cn.node], gpu::kServiceClass)) {\n'
            '        std::vector<uint8_t> so;\n'
            '        int32_t r = gpu::method(cn.type, selector, scalars, inband, ool_addr && ool_out ? ool_out : inband_out,\n'
            '                                oscal, so);\n'
            '        if (r) {\n'
            '          ILOG(kMissing, "GPU client %#x method %u -> %#x", cn.type, selector, r);\n'
            '          out.ret = r;\n'
            '          return true;\n'
            '        }\n'
            '        if (ool_addr && ool_out) {\n'
            '          if (so.size() > ool_out || !vm::range_in_guest(ool_addr, so.size())) {\n'
            '            out.ret = kIOReturnBadArgument;\n'
            '            return true;\n'
            '          }\n'
            '          memcpy(reinterpret_cast<void*>(ool_addr), so.data(), so.size());\n'
            '          ool_written = so.size();\n'
            '          inband_out = 0;\n'
            '        } else {\n'
            '          obytes = so;\n'
            '          inband_out = static_cast<uint32_t>(so.size());\n'
            '        }\n'
            '      } else if (cls == "IOSurfaceRoot" && async) {',
            '      } else if (cls == "IOSurfaceRoot" && async) {',
        ),
    )

    # 7c. Expand zero-context-save fast-SVC for getppid/getuid/geteuid/getgid/getegid (Carryseed PR #27)
    #     Use explicit uint32_t offsets published/verified by static_assert in proc.cpp so struct layout
    #     can never silently drift.
    patch_file(
        'proc.cpp',
        (
            'extern "C" __attribute__((visibility("hidden"))) uint32_t g_fast_pid = 0;',
            'extern "C" {\n'
            '__attribute__((visibility("hidden"))) uint32_t g_fast_pid = 0;\n'
            '__attribute__((visibility("hidden"))) const void* g_fast_proc = nullptr;\n'
            '__attribute__((visibility("hidden"))) uint8_t g_fast_cred_assumed = 0;\n'
            '__attribute__((visibility("hidden"))) uint32_t g_fast_off_ppid = offsetof(Proc, ppid);\n'
            '__attribute__((visibility("hidden"))) uint32_t g_fast_off_ruid = offsetof(Proc, cred) + offsetof(Cred, ruid);\n'
            '__attribute__((visibility("hidden"))) uint32_t g_fast_off_euid = offsetof(Proc, cred) + offsetof(Cred, euid);\n'
            '__attribute__((visibility("hidden"))) uint32_t g_fast_off_rgid = offsetof(Proc, cred) + offsetof(Cred, rgid);\n'
            '__attribute__((visibility("hidden"))) uint32_t g_fast_off_egid = offsetof(Proc, cred) + offsetof(Cred, egid);\n'
            '}\n'
            'static_assert(sizeof(Proc::ppid) == 4 && sizeof(Cred::ruid) == 4 && sizeof(Cred::euid) == 4 &&\n'
            '              sizeof(Cred::rgid) == 4 && sizeof(Cred::egid) == 4);',
        ),
        (
            '  g_self = 0;\n'
            '  g_fast_pid = static_cast<uint32_t>(pid);',
            '  g_self = 0;\n'
            '  g_fast_pid = static_cast<uint32_t>(pid);\n'
            '  g_fast_proc = &g->procs[0];\n'
            '  g_fast_cred_assumed = 0;',
        ),
        (
            '  if (!setexec) {\n'
            '    g_self = pslot;\n'
            '    g_fast_pid = static_cast<uint32_t>(pid);',
            '  if (!setexec) {\n'
            '    g_self = pslot;\n'
            '    g_fast_pid = static_cast<uint32_t>(pid);\n'
            '    g_fast_proc = &g->procs[pslot];\n'
            '    g_fast_cred_assumed = 0;',
        ),
        (
            '  g_self = pslot;\n'
            '  g_fast_pid = static_cast<uint32_t>(pid);',
            '  g_self = pslot;\n'
            '  g_fast_pid = static_cast<uint32_t>(pid);\n'
            '  g_fast_proc = &g->procs[pslot];\n'
            '  g_fast_cred_assumed = 0;',
        ),
        (
            '  t_cred = {uid, uid, uid, gid, gid, gid};\n'
            '  t_assumed_by = self().pid;\n'
            '  return 0;',
            '  t_cred = {uid, uid, uid, gid, gid, gid};\n'
            '  t_assumed_by = self().pid;\n'
            '  __atomic_store_n(&g_fast_cred_assumed, 1u, __ATOMIC_RELEASE);\n'
            '  return 0;',
        ),
    )
    patch_file(
        'entry.S',
        (
            '    sub  x15, x16, #20                  // B_getpid\n'
            '    cbz  x15, .Lfast_getpid\n'
            '    sub  x15, x16, #372                 // B_thread_selfid\n'
            '    cbz  x15, .Lfast_thread_selfid\n'
            '    sub  x15, x16, #327                 // B_issetugid\n'
            '    cbz  x15, .Lfast_bsd_ok',
            '    sub  x15, x16, #20                  // B_getpid\n'
            '    cbz  x15, .Lfast_getpid\n'
            '    sub  x15, x16, #39                  // B_getppid\n'
            '    cbz  x15, .Lfast_getppid\n'
            '    sub  x15, x16, #24                  // B_getuid\n'
            '    cbz  x15, .Lfast_getuid\n'
            '    sub  x15, x16, #25                  // B_geteuid\n'
            '    cbz  x15, .Lfast_geteuid\n'
            '    sub  x15, x16, #47                  // B_getgid\n'
            '    cbz  x15, .Lfast_getgid\n'
            '    sub  x15, x16, #43                  // B_getegid\n'
            '    cbz  x15, .Lfast_getegid\n'
            '    sub  x15, x16, #372                 // B_thread_selfid\n'
            '    cbz  x15, .Lfast_thread_selfid',
        ),
        (
            '.Lfast_getpid:\n'
            '    LAB_FAST_GUARD\n'
            '    adrp x15, g_fast_pid\n'
            '    ldr  w15, [x15, :lo12:g_fast_pid]\n'
            '    cbz  w15, .Lfast_svc_slow\n'
            '    mov  w0, w15\n'
            '    mov  x1, #0\n'
            '    mrs  x15, nzcv\n'
            '    bic  x15, x15, #(1 << 29)\n'
            '    msr  nzcv, x15\n'
            '    b    .Lfast_ret',
            '.Lfast_getpid:\n'
            '    LAB_FAST_GUARD\n'
            '    adrp x15, g_fast_pid\n'
            '    ldr  w15, [x15, :lo12:g_fast_pid]\n'
            '    cbz  w15, .Lfast_svc_slow\n'
            '.Lfast_bsd_w15_ret:\n'
            '    mov  w0, w15\n'
            '    mov  x1, #0\n'
            '    mrs  x15, nzcv\n'
            '    bic  x15, x15, #(1 << 29)\n'
            '    msr  nzcv, x15\n'
            '    b    .Lfast_ret\n'
            '\n'
            '.Lfast_getppid:\n'
            '    LAB_FAST_GUARD\n'
            '    adrp x16, g_fast_off_ppid\n'
            '    ldr  w16, [x16, :lo12:g_fast_off_ppid]\n'
            '    b    .Lfast_proc_word\n'
            '.Lfast_getuid:\n'
            '    LAB_FAST_GUARD\n'
            '    adrp x16, g_fast_off_ruid\n'
            '    ldr  w16, [x16, :lo12:g_fast_off_ruid]\n'
            '    b    .Lfast_cred_word\n'
            '.Lfast_geteuid:\n'
            '    LAB_FAST_GUARD\n'
            '    adrp x16, g_fast_off_euid\n'
            '    ldr  w16, [x16, :lo12:g_fast_off_euid]\n'
            '    b    .Lfast_cred_word\n'
            '.Lfast_getgid:\n'
            '    LAB_FAST_GUARD\n'
            '    adrp x16, g_fast_off_rgid\n'
            '    ldr  w16, [x16, :lo12:g_fast_off_rgid]\n'
            '    b    .Lfast_cred_word\n'
            '.Lfast_getegid:\n'
            '    LAB_FAST_GUARD\n'
            '    adrp x16, g_fast_off_egid\n'
            '    ldr  w16, [x16, :lo12:g_fast_off_egid]\n'
            '.Lfast_cred_word:\n'
            '    adrp x15, g_fast_cred_assumed\n'
            '    ldrb w15, [x15, :lo12:g_fast_cred_assumed]\n'
            '    cbnz w15, .Lfast_svc_slow\n'
            '.Lfast_proc_word:\n'
            '    adrp x15, g_fast_proc\n'
            '    ldr  x15, [x15, :lo12:g_fast_proc]\n'
            '    cbz  x15, .Lfast_svc_slow\n'
            '    ldr  w15, [x15, x16]\n'
            '    b    .Lfast_bsd_w15_ret',
        ),
    )
    applied.append('V28_STACK_FASTSVC')

# ==============================================================================
# 8. V28_STABILITY: Tier 2 stability, memory-leak, fork, IPC, DNS & swap fixes
# ==============================================================================
if flag('V28_STABILITY'):
    # 8a. Dynamic 256-bucket psynch mutex entries (iDroid #5263)
    if not flag('V28_ULOCK_FAST'):
        patch_file('bsd.cpp', ('#include "kevent.h"', '#include "kevent.h"\n#include "lock.h"'))
    patch_file(
        'trap.h',
        (
            'void reset_sync_after_fork();',
            'void reset_sync_after_fork(bool exec = false);',
        ),
    )
    patch_file(
        'bsd.cpp',
        (
            'struct MutexGrant {\n'
            '  std::atomic<uint64_t> addr{0};\n'
            '  std::atomic<uint32_t> grants{0};\n'
            '};\n'
            'constexpr int kMutexSlots = 4096;\n'
            'MutexGrant g_mutex_grants[kMutexSlots];\n'
            '\n'
            'MutexGrant* mutex_slot(uint64_t m) {\n'
            '  uint32_t h = static_cast<uint32_t>((m >> 3) * 2654435761u) % kMutexSlots;\n'
            '  for (int i = 0; i < kMutexSlots; ++i) {\n'
            '    MutexGrant& g = g_mutex_grants[(h + i) % kMutexSlots];\n'
            '    uint64_t cur = g.addr.load();\n'
            '    if (cur == m) return &g;\n'
            '    if (cur == 0) {\n'
            '      uint64_t zero = 0;\n'
            '      if (g.addr.compare_exchange_strong(zero, m) || zero == m) return &g;\n'
            '    }\n'
            '  }\n'
            '  return nullptr;\n'
            '}',
            'struct MutexGrant {\n'
            '  MutexGrant* next = nullptr;\n'
            '  uint64_t addr = 0;\n'
            '  uint32_t waiters = 0;\n'
            '  std::atomic<uint32_t> grants{0};\n'
            '};\n'
            'struct MutexBucket {\n'
            '  Lock lock;\n'
            '  MutexGrant* used = nullptr;\n'
            '  MutexGrant* spare = nullptr;\n'
            '};\n'
            'constexpr int kMutexBuckets = 256;\n'
            'MutexBucket g_mutex_grants[kMutexBuckets];\n'
            '\n'
            'MutexBucket& mutex_bucket(uint64_t m) {\n'
            '  return g_mutex_grants[static_cast<uint32_t>((m >> 3) * 2654435761u) >> 24];\n'
            '}\n'
            '\n'
            'MutexGrant* mutex_grant(MutexBucket& b, uint64_t m) {\n'
            '  for (MutexGrant* g = b.used; g; g = g->next)\n'
            '    if (g->addr == m) return g;\n'
            '  MutexGrant* g = b.spare;\n'
            '  if (g) b.spare = g->next;\n'
            '  else if (!(g = new (std::nothrow) MutexGrant)) return nullptr;\n'
            '  g->addr = m;\n'
            '  g->waiters = 0;\n'
            '  g->grants.store(0, std::memory_order_relaxed);\n'
            '  g->next = b.used;\n'
            '  b.used = g;\n'
            '  return g;\n'
            '}\n'
            '\n'
            'void mutex_release(MutexBucket& b, MutexGrant* g) {\n'
            '  if (g->waiters || g->grants.load()) return;\n'
            '  MutexGrant** at = &b.used;\n'
            '  while (*at != g) at = &(*at)->next;\n'
            '  *at = g->next;\n'
            '  g->next = b.spare;\n'
            '  b.spare = g;\n'
            '}',
        ),
        (
            'void reset_sync_after_fork() {',
            'void reset_sync_after_fork(bool exec) {',
        ),
        (
            '  for (auto& g : g_mutex_grants) {\n'
            '    g.addr.store(0);\n'
            '    g.grants.store(0);\n'
            '  }',
            '  for (auto& b : g_mutex_grants) {\n'
            '    if (!exec) new (&b) MutexBucket();\n'
            '    while (MutexGrant* g = b.used) {\n'
            '      g->waiters = 0;\n'
            '      g->grants.store(0, std::memory_order_relaxed);\n'
            '      mutex_release(b, g);\n'
            '    }\n'
            '  }',
        ),
        (
            'Sys psynch_mutexwait(uint64_t m) {\n'
            '  MutexGrant* g = mutex_slot(m);\n'
            '  if (!g) return Sys::fail(d::ENOMEM_);\n'
            '  while (true) {\n'
            '    uint32_t v = g->grants.load();\n'
            '    if (v > 0) {\n'
            '      if (g->grants.compare_exchange_weak(v, v - 1)) return Sys::ok(0);\n'
            '      continue;\n'
            '    }\n'
            '    syscall(SYS_futex, &g->grants, FUTEX_WAIT_PRIVATE, 0, nullptr, nullptr, 0);\n'
            '  }\n'
            '}\n'
            '\n'
            'Sys psynch_mutexdrop(uint64_t m) {\n'
            '  MutexGrant* g = mutex_slot(m);\n'
            '  if (!g) return Sys::fail(d::ENOMEM_);\n'
            '  g->grants.fetch_add(1);\n'
            '  syscall(SYS_futex, &g->grants, FUTEX_WAKE_PRIVATE, 1, nullptr, nullptr, 0);\n'
            '  return Sys::ok(0);\n'
            '}',
            'Sys psynch_mutexwait(uint64_t m) {\n'
            '  MutexBucket& b = mutex_bucket(m);\n'
            '  MutexGrant* g;\n'
            '  {\n'
            '    Hold hold(b.lock);\n'
            '    g = mutex_grant(b, m);\n'
            '    if (!g) return Sys::fail(d::ENOMEM_);\n'
            '    ++g->waiters;\n'
            '    while (true) {\n'
            '      if (g->grants.load()) {\n'
            '        g->grants.fetch_sub(1);\n'
            '        break;\n'
            '      }\n'
            '      b.lock.unlock();\n'
            '      syscall(SYS_futex, &g->grants, FUTEX_WAIT_PRIVATE, 0, nullptr, nullptr, 0);\n'
            '      b.lock.lock();\n'
            '    }\n'
            '    --g->waiters;\n'
            '    mutex_release(b, g);\n'
            '  }\n'
            '  return Sys::ok(0);\n'
            '}\n'
            '\n'
            'Sys psynch_mutexdrop(uint64_t m) {\n'
            '  MutexBucket& b = mutex_bucket(m);\n'
            '  MutexGrant* g;\n'
            '  bool wake;\n'
            '  {\n'
            '    Hold hold(b.lock);\n'
            '    g = mutex_grant(b, m);\n'
            '    if (!g) return Sys::fail(d::ENOMEM_);\n'
            '    g->grants.fetch_add(1);\n'
            '    wake = g->waiters != 0;\n'
            '  }\n'
            '  if (wake) syscall(SYS_futex, &g->grants, FUTEX_WAKE_PRIVATE, 1, nullptr, nullptr, 0);\n'
            '  return Sys::ok(0);\n'
            '}',
        ),
    )
    patch_file(
        'proc.cpp',
        (
            '  trap::reset_sync_after_fork();\n'
            '  note_exec();',
            '  trap::reset_sync_after_fork(/*exec=*/true);\n'
            '  note_exec();',
        ),
    )

    # 8b. vm.cpp: retry write_held once per make_shareable move (iDroid #5193) +
    #     futex Lock g_lock + before_fork/after_fork (Carryseed d77eb57c51)
    patch_file(
        'vm.h',
        (
            'void reset();',
            'void reset();\n'
            'void before_fork();\n'
            'void after_fork();',
        ),
    )
    patch_file(
        'vm.cpp',
        (
            '#include <mutex>\n'
            '\n'
            '#include "identity.h"',
            '#include <mutex>\n'
            '#include <new>\n'
            '\n'
            '#include "identity.h"\n'
            '#include "lock.h"',
        ),
        (
            'std::atomic_flag g_lock = ATOMIC_FLAG_INIT;',
            'Lock g_lock;',
        ),
        (
            'struct Guard {\n'
            '  Guard() { while (g_lock.test_and_set(std::memory_order_acquire)) {} }\n'
            '  ~Guard() { g_lock.clear(std::memory_order_release); }\n'
            '};',
            'struct Guard {\n'
            '  Hold h{g_lock};\n'
            '};',
        ),
        (
            '  g_alloc_cur = 0;\n'
            '  g_heap_cur = 0;\n'
            '  g_lock.clear();\n'
            '  reset_share_after_fork();\n'
            '}',
            '  g_alloc_cur = 0;\n'
            '  g_heap_cur = 0;\n'
            '  new (&g_lock) Lock();\n'
            '  reset_share_after_fork();\n'
            '}',
        ),
        (
            '  g_alloc_cur = 0;\n'
            '  g_heap_cur = 0;\n'
            '  g_lock.clear();\n'
            '  reset_share_after_fork();\n'
            '  set_range((kNestingStart',
            '  g_alloc_cur = 0;\n'
            '  g_heap_cur = 0;\n'
            '  new (&g_lock) Lock();\n'
            '  reset_share_after_fork();\n'
            '  set_range((kNestingStart',
        ),
        (
            'bool write_held(uint64_t addr) {\n'
            '  if (addr < g_held_lo.load() || addr >= g_held_hi.load()) return false;\n'
            '  while (g_holding.load() == 1) shm::wait(&g_holding, 1, 100 * 1000000ll);\n'
            '  // One taken while the range was held; a fault there long after it is another matter.\n'
            '  return monotonic_ns() - g_released_ns.load() < 2 * 1000000000ll;\n'
            '}',
            'void before_fork() { g_lock.lock(); }\n'
            'void after_fork() { g_lock.unlock(); }\n'
            '\n'
            'bool write_held(uint64_t addr) {\n'
            '  if (addr < g_held_lo.load() || addr >= g_held_hi.load()) return false;\n'
            '  while (g_holding.load() == 1) shm::wait(&g_holding, 1, 100 * 1000000ll);\n'
            '  // iDroid #5193: retry a thread at most once per make_shareable release.\n'
            '  const int64_t released = g_released_ns.load();\n'
            '  static thread_local int64_t retried = 0;\n'
            '  if (retried == released || monotonic_ns() - released >= 2 * 1000000000ll) return false;\n'
            '  retried = released;\n'
            '  return true;\n'
            '}',
        ),
    )

    # 8c. signals.cpp: preserve errno across idroid_signal_dispatch (Carryseed e9b5bf2aa3)
    patch_file(
        'signals.cpp',
        (
            'extern "C" void idroid_signal_dispatch(int sig, siginfo_t* si, void* ctx) {\n'
            '  auto* uc = static_cast<ucontext_t*>(ctx);',
            'extern "C" void idroid_signal_dispatch(int sig, siginfo_t* si, void* ctx) {\n'
            '  struct KeepErrno {\n'
            '    int e = errno;\n'
            '    ~KeepErrno() { errno = e; }\n'
            '  } keep_errno;\n'
            '  auto* uc = static_cast<ucontext_t*>(ctx);',
        ),
    )

    # 8d. iosurface.cpp + iosurface.h + proc.cpp: fork locks (d77eb57c51) +
    #     reclaim dead processes' IOSurfaces (Carryseed 642f82fe17)
    patch_file(
        'iosurface.h',
        (
            'void reset_after_fork();\n'
            'void port_gone(uint32_t id);',
            'void reset_after_fork();\n'
            'void before_fork();\n'
            'void after_fork();\n'
            'void port_gone(uint32_t id);\n'
            'void process_gone(int32_t pid);',
        ),
    )
    patch_file(
        'iosurface.cpp',
        (
            '#include "shm.h"\n'
            '#include "vm.h"',
            '#include "shm.h"\n'
            '#include "signals.h"\n'
            '#include "vm.h"',
        ),
        (
            '  bool on_gpu;  // the GPU was asked to work on it in place\n'
            '  uint64_t ram_at, ram_len;\n'
            '};\n'
            '\n'
            'struct Table {\n'
            '  shm::Lock lock;\n'
            '  uint32_t next_id;\n'
            '  Surface s[kMaxSurfaces];\n'
            '};',
            '  bool on_gpu;  // the GPU was asked to work on it in place\n'
            '  uint64_t ram_at, ram_len;\n'
            '  uint32_t holders;  // per-process reference list head in Table::h (0: none)\n'
            '  bool uncounted;    // fallback if kMaxHolders exhausted\n'
            '};\n'
            '\n'
            'struct Holder {\n'
            '  int32_t pid;\n'
            '  int32_t refs;\n'
            '  uint32_t next;\n'
            '};\n'
            'constexpr uint32_t kMaxHolders = 65536;\n'
            '\n'
            'struct Table {\n'
            '  shm::Lock lock;\n'
            '  uint32_t next_id;\n'
            '  uint32_t holders_made, holders_free;\n'
            '  Surface s[kMaxSurfaces];\n'
            '  Holder h[kMaxHolders];\n'
            '};',
        ),
        (
            'Surface* find(uint32_t id) {\n'
            '  for (auto& s : g->s)\n'
            '    if (s.used && !s.dying && s.id == id) return &s;\n'
            '  return nullptr;\n'
            '}',
            'Surface* find(uint32_t id) {\n'
            '  for (auto& s : g->s)\n'
            '    if (s.used && !s.dying && s.id == id) return &s;\n'
            '  return nullptr;\n'
            '}\n'
            '\n'
            'void take_ref(Surface& s) {\n'
            '  const int32_t pid = getpid();\n'
            '  s.refs++;\n'
            '  for (uint32_t i = s.holders; i; i = g->h[i].next)\n'
            '    if (g->h[i].pid == pid) { g->h[i].refs++; return; }\n'
            '  uint32_t i = g->holders_free;\n'
            '  if (i) g->holders_free = g->h[i].next;\n'
            '  else if (g->holders_made + 1 < kMaxHolders) i = ++g->holders_made;\n'
            '  else { s.uncounted = true; return; }\n'
            '  g->h[i] = {pid, 1, s.holders};\n'
            '  s.holders = i;\n'
            '}\n'
            '\n'
            'int32_t give_refs(Surface& s, int32_t pid, int32_t refs) {\n'
            '  for (uint32_t* at = &s.holders; *at; at = &g->h[*at].next) {\n'
            '    Holder& h = g->h[*at];\n'
            '    if (h.pid != pid) continue;\n'
            '    const int32_t given = refs && refs < h.refs ? refs : h.refs;\n'
            '    if ((h.refs -= given) == 0) {\n'
            '      const uint32_t i = *at;\n'
            '      *at = h.next;\n'
            '      h = {0, 0, g->holders_free};\n'
            '      g->holders_free = i;\n'
            '    }\n'
            '    s.refs -= given;\n'
            '    return given;\n'
            '  }\n'
            '  return 0;\n'
            '}',
        ),
        (
            'bool attach(uint32_t id, uint64_t alloc_size, bool create, Local* out, bool in_ram = false, uint64_t ram_at = 0) {\n'
            '  std::lock_guard<std::mutex> hold(g_local_lock);\n'
            '  for (auto& l : g_local)\n'
            '    if (l.id == id) { l.refs++; *out = l; return true; }\n'
            '  char f[path::kMax + 64];\n'
            '  uint64_t len = kStatePage + alloc_size;\n'
            '  int fd = -1;\n'
            '  uint64_t ram_size = 0;\n'
            '  if (in_ram) {\n'
            '    if (!gpu::surface_ram(&fd, &ram_size) || ram_at > ram_size || len > ram_size - ram_at) {',
            'bool attach(uint32_t id, uint64_t alloc_size, bool create, Local* out, bool in_ram = false, uint64_t ram_at = 0) {\n'
            '  int ram_fd = -1;\n'
            '  uint64_t ram_size = 0;\n'
            '  const bool have_ram = in_ram && gpu::surface_ram(&ram_fd, &ram_size);\n'
            '  std::lock_guard<std::mutex> hold(g_local_lock);\n'
            '  for (auto& l : g_local)\n'
            '    if (l.id == id) { l.refs++; *out = l; return true; }\n'
            '  char f[path::kMax + 64];\n'
            '  uint64_t len = kStatePage + alloc_size;\n'
            '  int fd = ram_fd;\n'
            '  if (in_ram) {\n'
            '    if (!have_ram || ram_at > ram_size || len > ram_size - ram_at) {',
        ),
        (
            'void drop_global(uint32_t id) {\n'
            '  bool gone = false, in_ram = false, on_gpu = false;\n'
            '  uint64_t ram_at = 0, ram_len = 0;\n'
            '  {\n'
            '    shm::Hold h(g->lock);\n'
            '    Surface* s = find(id);\n'
            '    if (s && --s->refs <= 0) {\n'
            '      gone = true;\n'
            '      in_ram = s->in_ram, on_gpu = s->on_gpu, ram_at = s->ram_at, ram_len = s->ram_len;\n'
            '      if (in_ram) s->dying = true;  // its part of the surface RAM stays its own for now\n'
            '      else s->used = false;\n'
            '    }\n'
            '  }\n'
            '  if (!gone) return;',
            'struct Gone {\n'
            '  uint32_t id;\n'
            '  bool in_ram, on_gpu;\n'
            '  uint64_t ram_at, ram_len;\n'
            '};\n'
            '\n'
            'Gone end_surface(Surface& s) {\n'
            '  while (s.holders) give_refs(s, g->h[s.holders].pid, 0);\n'
            '  if (s.in_ram) s.dying = true;\n'
            '  else s.used = false;\n'
            '  return {s.id, s.in_ram, s.on_gpu, s.ram_at, s.ram_len};\n'
            '}\n'
            '\n'
            'void clean_up(const Gone& gone);\n'
            '\n'
            'void drop_global(uint32_t id, bool mine = true) {\n'
            '  Gone gone{};\n'
            '  {\n'
            '    shm::Hold h(g->lock);\n'
            '    Surface* s = find(id);\n'
            '    if (!s) return;\n'
            '    if (!mine) s->refs--;\n'
            '    else if (!give_refs(*s, getpid(), 1)) {\n'
            '      if (!s->uncounted) return;\n'
            '      s->refs--;\n'
            '    }\n'
            '    if (s->refs > 0) return;\n'
            '    gone = end_surface(*s);\n'
            '  }\n'
            '  clean_up(gone);\n'
            '}\n'
            '\n'
            'void clean_up(const Gone& gone) {\n'
            '  const auto [id, in_ram, on_gpu, ram_at, ram_len] = gone;',
        ),
        (
            '    Surface* s = find(id);\n'
            '    if (!s) return kIOReturnNotFound;\n'
            '    s->refs++;\n'
            '    p = s->p;',
            '    Surface* s = find(id);\n'
            '    if (!s) return kIOReturnNotFound;\n'
            '    take_ref(*s);\n'
            '    p = s->p;',
        ),
        (
            'void port_gone(uint32_t id) { drop_global(id); }',
            'void port_gone(uint32_t id) { drop_global(id, false); }\n'
            '\n'
            'void process_gone(int32_t pid) {\n'
            '  if (!g || pid <= 0) return;\n'
            '  auto* gone = new std::vector<Gone>;\n'
            '  uint64_t bytes = 0;\n'
            '  {\n'
            '    shm::Hold h(g->lock);\n'
            '    for (auto& s : g->s) {\n'
            '      if (!s.used || s.dying || !give_refs(s, pid, 0) || s.refs > 0) continue;\n'
            '      gone->push_back(end_surface(s));\n'
            '      bytes += s.ram_len;\n'
            '    }\n'
            '  }\n'
            '  if (gone->empty()) { delete gone; return; }\n'
            '  ILOG(kMissing, "IOSurface: host pid %d ended with %zu surfaces (%llu KiB)", pid, gone->size(),\n'
            '       (unsigned long long)(bytes >> 10));\n'
            '  auto clean = [](void* arg) -> void* {\n'
            '    auto* list = static_cast<std::vector<Gone>*>(arg);\n'
            '    for (const Gone& one : *list) clean_up(one);\n'
            '    delete list;\n'
            '    return nullptr;\n'
            '  };\n'
            '  pthread_t thread;\n'
            '  if (create_host_thread(&thread, nullptr, clean, gone) == 0) pthread_detach(thread);\n'
            '  else clean(gone);\n'
            '}',
        ),
        (
            'void reset_after_fork() {',
            'void before_fork() { g_local_lock.lock(); }\n'
            'void after_fork() { g_local_lock.unlock(); }\n'
            '\n'
            'void reset_after_fork() {',
        ),
        (
            '            s = {true, id, 1, p, in_ram, false, false, ram_at, ram_len};',
            '            s = {true, id, 0, p, in_ram, false, false, ram_at, ram_len, 0, false};\n'
            '            take_ref(s);',
        ),
        (
            '    p = s->p;\n'
            '    s->refs++;\n'
            '    in_ram = s->in_ram, ram_at = s->ram_at;',
            '    p = s->p;\n'
            '    take_ref(*s);\n'
            '    in_ram = s->in_ram, ram_at = s->ram_at;',
        ),
        (
            '        s = {true, made, 1, p, true, false, false, at, ram_len};',
            '        s = {true, made, 0, p, true, false, false, at, ram_len, 0, false};\n'
            '        take_ref(s);',
        ),
        (
            'void unlend(uint32_t id) { drop_global(id); }',
            'void unlend(uint32_t id) { drop_global(id, false); }',
        ),
    )
    patch_file(
        'proc.cpp',
        (
            '  trap::codesign_before_fork();\n'
            '  pid_t child = ::fork();\n'
            '  const int saved_errno = errno;\n'
            '  if (child == 0) {\n'
            '    path::fork_child();\n'
            '    trap::reset_aio(true);\n'
            '  }\n'
            '  trap::codesign_after_fork();',
            '  trap::codesign_before_fork();\n'
            '  iosurface::before_fork();\n'
            '  vm::before_fork();\n'
            '  pid_t child = ::fork();\n'
            '  const int saved_errno = errno;\n'
            '  vm::after_fork();\n'
            '  iosurface::after_fork();\n'
            '  if (child == 0) {\n'
            '    path::fork_child();\n'
            '    trap::reset_aio(true);\n'
            '  }\n'
            '  trap::codesign_after_fork(child == 0);',
        ),
        (
            '  iosurface::reset();\n'
            '  gpu::reset();',
            '  iosurface::reset();\n'
            '  gpu::reset();\n'
            '  iosurface::process_gone(getpid());',
        ),
        (
            '    if (task >= 0) ipc::task_destroy(task, kids[i].pid);\n'
            '    torch::release_process(static_cast<int32_t>(kids[i].host));',
            '    if (task >= 0) ipc::task_destroy(task, kids[i].pid);\n'
            '    torch::release_process(static_cast<int32_t>(kids[i].host));\n'
            '    iosurface::process_gone(static_cast<int32_t>(kids[i].host));',
        ),
        (
            '    if (WIFEXITED(st) || WIFSIGNALED(st)) torch::release_process(static_cast<int32_t>(r));\n'
            '  }\n'
            '}',
            '    if (WIFEXITED(st) || WIFSIGNALED(st)) {\n'
            '      torch::release_process(static_cast<int32_t>(r));\n'
            '      iosurface::process_gone(static_cast<int32_t>(r));\n'
            '    }\n'
            '  }\n'
            '}',
        ),
        (
            '    if (WIFEXITED(st) || WIFSIGNALED(st)) torch::release_process(static_cast<int32_t>(r));\n'
            '    if (autoreap && (WIFEXITED(st) || WIFSIGNALED(st))) continue;',
            '    if (WIFEXITED(st) || WIFSIGNALED(st)) {\n'
            '      torch::release_process(static_cast<int32_t>(r));\n'
            '      iosurface::process_gone(static_cast<int32_t>(r));\n'
            '    }\n'
            '    if (autoreap && (WIFEXITED(st) || WIFSIGNALED(st))) continue;',
        ),
    )

    # 8e. codesign_parse.h + codesign.cpp: bounds-checked parser & drop pinned CS_SuperBlob (Carryseed 08b5d6955c)
    (kernel / 'codesign_parse.h').write_text('''// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <unistd.h>

#include <cerrno>
#include <cstdint>
#include <cstdlib>
#include <cstring>

namespace idroid::trap::codesign_parse {

inline constexpr uint32_t kMaxBytes = 64u << 20;

inline uint32_t be32(const uint8_t* p) {
  return (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | p[3];
}
inline uint32_t le32(const uint8_t* p) {
  uint32_t v;
  memcpy(&v, p, 4);
  return v;
}

inline void sha256(const uint8_t* data, size_t len, uint8_t out[32]) {
  static constexpr uint32_t kK[64] = {
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  };
  auto rotr = [](uint32_t x, unsigned n) { return (x >> n) | (x << (32 - n)); };
  uint32_t h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                   0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
  auto compress = [&](const uint8_t blk[64]) {
    uint32_t w[64];
    for (int i = 0; i < 16; ++i) w[i] = be32(blk + i * 4);
    for (int i = 16; i < 64; ++i) {
      uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
      uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int i = 0; i < 64; ++i) {
      uint32_t S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      uint32_t ch = (e & f) ^ ((~e) & g);
      uint32_t t1 = hh + S1 + ch + kK[i] + w[i];
      uint32_t S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
      uint32_t t2 = S0 + maj;
      hh = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  };
  size_t off = 0;
  for (; off + 64 <= len; off += 64) compress(data + off);
  uint8_t tail[128] = {};
  size_t rem = len - off;
  if (rem) memcpy(tail, data + off, rem);
  tail[rem] = 0x80;
  size_t total = (rem < 56) ? 64 : 128;
  uint64_t bits = static_cast<uint64_t>(len) * 8;
  for (int i = 0; i < 8; ++i) tail[total - 1 - i] = static_cast<uint8_t>(bits >> (i * 8));
  compress(tail);
  if (total == 128) compress(tail + 64);
  for (int i = 0; i < 8; ++i) {
    out[i * 4 + 0] = static_cast<uint8_t>(h[i] >> 24);
    out[i * 4 + 1] = static_cast<uint8_t>(h[i] >> 16);
    out[i * 4 + 2] = static_cast<uint8_t>(h[i] >> 8);
    out[i * 4 + 3] = static_cast<uint8_t>(h[i]);
  }
}

struct Signature {
  char ident[256];
  char team[64];
  uint64_t slice_offset;
  uint8_t cdhash[20];
  bool has_cdhash;
  uint64_t superblob_at;
  uint32_t superblob_len;
  uint8_t* ents;
  uint32_t ents_len;
  uint8_t* der;
  uint32_t der_len;
};

inline void release(Signature* s) {
  free(s->ents);
  free(s->der);
  s->ents = s->der = nullptr;
  s->ents_len = s->der_len = 0;
}

inline bool pread_all(int fd, void* buf, size_t len, uint64_t off) {
  auto* dst = static_cast<uint8_t*>(buf);
  for (size_t done = 0; done < len;) {
    ssize_t n = pread(fd, dst + done, len - done, static_cast<off_t>(off + done));
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return false;
    done += static_cast<size_t>(n);
  }
  return true;
}

inline void keep(uint8_t** out, uint32_t* out_len, const uint8_t* p, uint32_t n) {
  uint8_t* copy = static_cast<uint8_t*>(malloc(n));
  if (!copy) return;
  memcpy(copy, p, n);
  free(*out);
  *out = copy;
  *out_len = n;
}

inline void copy_string(char* out, size_t cap, const uint8_t* blob, uint32_t len, uint32_t at) {
  size_t n = at < len ? strnlen(reinterpret_cast<const char*>(blob + at), len - at) : 0;
  if (n >= cap) n = cap - 1;
  memcpy(out, blob + at, n);
  out[n] = 0;
}

inline bool parse(int fd, Signature* s) {
  uint8_t h[32];
  uint64_t base = 0;
  if (!pread_all(fd, h, 32, 0)) return false;
  if (be32(h) == 0xCAFEBABE) {
    const uint32_t n = be32(h + 4);
    bool found = false;
    for (uint32_t i = 0; i < n && i < 8; ++i) {
      uint8_t a[20];
      if (!pread_all(fd, a, 20, 8 + i * 20)) break;
      if (be32(a) != 0x0100000C) continue;
      base = be32(a + 8);
      found = true;
      if ((be32(a + 4) & 0xff) == 2) break;
    }
    if (!found || !pread_all(fd, h, 32, base)) return false;
  }
  if (le32(h) != 0xFEEDFACF) return false;
  s->slice_offset = base;
  const uint32_t ncmds = le32(h + 16), sizeofcmds = le32(h + 20);
  if (sizeofcmds > kMaxBytes) return false;
  uint8_t* cmds = static_cast<uint8_t*>(malloc(sizeofcmds ? sizeofcmds : 1));
  if (!cmds) return false;
  uint32_t dataoff = 0, datasize = 0;
  if (pread_all(fd, cmds, sizeofcmds, base + 32)) {
    for (uint32_t i = 0, off = 0; i < ncmds && sizeofcmds - off >= 8; ++i) {
      const uint32_t cmd = le32(cmds + off), size = le32(cmds + off + 4);
      if (size < 8 || size > sizeofcmds - off) break;
      if (cmd == 0x1d && size >= 16) {
        dataoff = le32(cmds + off + 8);
        datasize = le32(cmds + off + 12);
      }
      off += size;
    }
  }
  free(cmds);
  if (datasize < 12 || datasize > kMaxBytes) return false;
  uint8_t* blob = static_cast<uint8_t*>(malloc(datasize));
  if (!blob) return false;
  bool ok = false;
  if (pread_all(fd, blob, datasize, base + dataoff) && be32(blob) == 0xfade0cc0) {
    const uint32_t len = be32(blob + 4);
    if (len >= 12 && len <= datasize) {
      s->superblob_at = base + dataoff;
      s->superblob_len = len;
    }
    uint32_t count = be32(blob + 8);
    if (count > (datasize - 12) / 8) count = (datasize - 12) / 8;
    for (uint32_t k = 0; k < count; ++k) {
      const uint32_t type = be32(blob + 12 + k * 8), at = be32(blob + 16 + k * 8);
      if (at > datasize - 8) continue;
      const uint8_t* b = blob + at;
      const uint32_t magic = be32(b), blen = be32(b + 4);
      if (blen < 8 || blen > datasize - at) continue;
      if (magic == 0xfade0c02 && (type == 0 || (type >= 0x1000 && type < 0x1005))) {
        if (type == 0 && blen >= 24) {
          copy_string(s->ident, sizeof s->ident, b, blen, be32(b + 20));
          if (be32(b + 8) >= 0x20200 && blen >= 52 && be32(b + 48))
            copy_string(s->team, sizeof s->team, b, blen, be32(b + 48));
          ok = true;
        }
        if (blen > 37 && b[37] == 2 && !s->has_cdhash) {
          uint8_t digest[32];
          sha256(b, blen, digest);
          memcpy(s->cdhash, digest, 20);
          s->has_cdhash = true;
        }
      } else if (magic == 0xfade7171) {
        keep(&s->ents, &s->ents_len, b, blen);
      } else if (magic == 0xfade7172) {
        keep(&s->der, &s->der_len, b, blen);
      }
    }
  }
  free(blob);
  return ok;
}

inline uint8_t* read_superblob(int fd, const Signature& s) {
  if (fd < 0 || s.superblob_len < 12) return nullptr;
  uint8_t* blob = static_cast<uint8_t*>(malloc(s.superblob_len));
  if (blob && (!pread_all(fd, blob, s.superblob_len, s.superblob_at) || be32(blob) != 0xfade0cc0 ||
               be32(blob + 4) != s.superblob_len)) {
    free(blob);
    blob = nullptr;
  }
  return blob;
}

}  // namespace idroid::trap::codesign_parse
''')
    patch_file(
        'trap.h',
        (
            'void codesign_after_fork();',
            'void codesign_after_fork(bool child = false);',
        ),
    )
    patch_file(
        'codesign.cpp',
        (
            '#include <mutex>\n',
            '#include <mutex>\n'
            '#include <new>\n',
        ),
        (
            'void codesign_after_fork() { g_sig_mu.unlock(); }',
            'void codesign_after_fork(bool child) {\n'
            '  if (child) new (&g_sig_mu) std::mutex();\n'
            '  else g_sig_mu.unlock();\n'
            '}',
        ),
        (
            '#include "darwin.h"',
            '#include "codesign_parse.h"\n'
            '#include "darwin.h"',
        ),
        (
            'struct Sig {\n'
            '  uint32_t hash;\n'
            '  char path[512];\n'
            '  FileId file;  // zero: nothing at the path\n'
            '  char ident[256];\n'
            '  char team[64];\n'
            '  uint64_t slice_offset;\n'
            '  uint8_t cdhash[20];\n'
            '  bool has_cdhash;\n'
            '  uint8_t* superblob;  // CS_SuperBlob (0xfade0cc0) for CS_OPS_BLOB\n'
            '  uint32_t superblob_len;\n'
            '  uint8_t* ents;       // XML entitlements blob, with its header\n'
            '  uint32_t ents_len;\n'
            '  uint8_t* der;        // DER entitlements blob, with its header\n'
            '  uint32_t der_len;\n'
            '};',
            'struct Sig : codesign_parse::Signature {\n'
            '  uint32_t hash;\n'
            '  char path[512];\n'
            '  FileId file;  // zero: nothing at the path\n'
            '};',
        ),
        (
            '  Sig& s = g_cache[idx];\n'
            '  free(s.superblob);\n'
            '  free(s.ents);\n'
            '  free(s.der);\n'
            '  s = {};\n'
            '  s.hash = h;\n'
            '  snprintf(s.path, sizeof s.path, "%s", guest_path);\n'
            '  s.file = now;\n'
            '  if (fd >= 0) {\n'
            '    load(fd, &s);\n'
            '    close(fd);\n'
            '  }\n'
            '  return &s;\n'
            '}',
            '  Sig& s = g_cache[idx];\n'
            '  codesign_parse::release(&s);\n'
            '  s = {};\n'
            '  s.hash = h;\n'
            '  snprintf(s.path, sizeof s.path, "%s", guest_path);\n'
            '  s.file = now;\n'
            '  if (fd >= 0) {\n'
            '    codesign_parse::parse(fd, &s);\n'
            '    close(fd);\n'
            '  }\n'
            '  return &s;\n'
            '}\n'
            '\n'
            'int reopen_sig(const Sig& s, const proc::ExecImage* img) {\n'
            '  char hp[path::kMax];\n'
            '  if (path::resolve(s.path, true, hp) == 0) {\n'
            '    int fd = open(hp, O_RDONLY | O_CLOEXEC);\n'
            '    struct stat st;\n'
            '    if (fd >= 0 && fstat(fd, &st) == 0 && file_id(st) == s.file) return fd;\n'
            '    if (fd >= 0) close(fd);\n'
            '  }\n'
            '  return img ? open_image(*img, s.file) : -1;\n'
            '}',
        ),
        (
            '  if (!start) {\n'
            '    memcpy(reinterpret_cast<void*>(uaddr), fake, 8);\n'
            '    return 0;\n'
            '  }\n'
            '  if (usize < length) {\n'
            '    uint32_t l = __builtin_bswap32(length);\n'
            '    memcpy(fake + 4, &l, 4);\n'
            '    memcpy(reinterpret_cast<void*>(uaddr), fake, 8);\n'
            '    return d::ERANGE_;\n'
            '  }',
            '  if (usize < length) {\n'
            '    uint32_t l = __builtin_bswap32(length);\n'
            '    memcpy(fake + 4, &l, 4);\n'
            '    memcpy(reinterpret_cast<void*>(uaddr), fake, 8);\n'
            '    return d::ERANGE_;\n'
            '  }\n'
            '  if (!start) {\n'
            '    memcpy(reinterpret_cast<void*>(uaddr), fake, 8);\n'
            '    return 0;\n'
            '  }',
        ),
        (
            '    case 10: {  // BLOB: embedded CS_SuperBlob (0xfade0cc0)\n'
            '      std::lock_guard<std::mutex> lock(g_sig_mu);\n'
            '      const Sig* s = sig_of(gpath, &img);\n'
            '      if (!s->superblob) return Sys::fail(d::ENOENT_);\n'
            '      int e = copy_token(s->superblob, s->superblob_len, usize, uaddr);\n'
            '      return e ? Sys::fail(e) : Sys::ok();\n'
            '    }',
            '    case 10: {  // BLOB: embedded CS_SuperBlob (0xfade0cc0), read on demand\n'
            '      uint8_t* blob = nullptr;\n'
            '      uint32_t len;\n'
            '      {\n'
            '        std::lock_guard<std::mutex> lock(g_sig_mu);\n'
            '        const Sig* s = sig_of(gpath, &img);\n'
            '        len = s->superblob_len;\n'
            '        if (!len) return Sys::fail(d::ENOENT_);\n'
            '        if (usize >= len) {\n'
            '          const int fd = reopen_sig(*s, &img);\n'
            '          blob = codesign_parse::read_superblob(fd, *s);\n'
            '          if (fd >= 0) close(fd);\n'
            '          if (!blob) return Sys::fail(d::EIO_);\n'
            '        }\n'
            '      }\n'
            '      int e = copy_token(blob, len, usize, uaddr);\n'
            '      free(blob);\n'
            '      return e ? Sys::fail(e) : Sys::ok();\n'
            '    }',
        ),
    )
    # Remove unused legacy sha256/be32/le32/load helpers in codesign.cpp cleanly
    p_cs = kernel / 'codesign.cpp'
    s_cs = p_cs.read_text()
    i0 = s_cs.index('uint32_t be32(')
    i1 = s_cs.index('// Which file a signature was read from.')
    s_cs = s_cs[:i0] + s_cs[i1:]
    i2 = s_cs.index('// Reads the signature of a (thin or fat) arm64e Mach-O')
    i3 = s_cs.index('// A descriptor on the file a process runs')
    s_cs = s_cs[:i2] + s_cs[i3:]
    p_cs.write_text(s_cs)

    # 8f. ipc.cpp: hold_dest/drop_dest (NO_SENDERS -> stops logd 256 KiB/proc leak) +
    #     forget_kept when special/registered ports die (Carryseed acfe553115)
    patch_file(
        'ipc.cpp',
        (
            '  uint32_t dest_right;\n'
            '  uint32_t reply_port;',
            '  uint32_t dest_right;\n'
            '  uint32_t dest_held;\n'
            '  uint32_t reply_port;',
        ),
        (
            '  int32_t owner_task;  // kernel objects that are a task\'s',
            '  bool kept;           // held by id in task/host special/registered/exc tables\n'
            '  int32_t owner_task;  // kernel objects that are a task\'s',
        ),
        (
            'void destroy_msg(Msg* m) {\n'
            '  if (!m) return;',
            'void hold_dest(Msg* m, uint32_t id, uint8_t right) {\n'
            '  m->dest_right = right;\n'
            '  if (right == R_SEND) m->dest_held = id;\n'
            '}\n'
            '\n'
            'void drop_dest(Msg* m) {\n'
            '  const uint32_t id = m->dest_held;\n'
            '  m->dest_held = 0;\n'
            '  if (id && g->ports[id].used && g->ports[id].alive) drop_send(id);\n'
            '}\n'
            '\n'
            'void destroy_msg(Msg* m) {\n'
            '  if (!m) return;\n'
            '  drop_dest(m);',
        ),
        (
            'void kill_port(uint32_t id, bool wake_self) {',
            'void forget_kept(uint32_t id) {\n'
            '  auto forget = [id](uint32_t& slot) { if (slot == id) slot = kDead; };\n'
            '  for (uint32_t& slot : g->host_special) forget(slot);\n'
            '  for (uint32_t t = 0; t < g->task_hi; ++t) {\n'
            '    Task& tk = g->tasks[t];\n'
            '    if (!tk.used) continue;\n'
            '    for (uint32_t& slot : tk.special) forget(slot);\n'
            '    for (uint32_t& slot : tk.registered) forget(slot);\n'
            '  }\n'
            '}\n'
            '\n'
            'void kill_port(uint32_t id, bool wake_self) {',
        ),
        (
            '  p.alive = false;\n'
            '  p.recv_task = -1;\n'
            '  while (Msg* m = p.head) {',
            '  p.alive = false;\n'
            '  p.recv_task = -1;\n'
            '  if (p.kept) forget_kept(id);\n'
            '  while (Msg* m = p.head) {',
        ),
        (
            '  meta.seqno = dp.seqno++;\n'
            '  meta.context = dp.context;',
            '  meta.seqno = dp.seqno++;\n'
            '  meta.context = dp.context;\n'
            '  drop_dest(m);',
        ),
        (
            '    id = e->port;\n'
            '    g->ports[id].srights++;\n'
            '  }\n'
            '  drop_send(g->tasks[t].special[which]);',
            '    id = e->port;\n'
            '    g->ports[id].srights++;\n'
            '    g->ports[id].kept = true;\n'
            '  }\n'
            '  drop_send(g->tasks[t].special[which]);',
        ),
        (
            '    id = e->port;\n'
            '    g->ports[id].srights++;\n'
            '  }\n'
            '  drop_send(g->host_special[which]);',
            '    id = e->port;\n'
            '    g->ports[id].srights++;\n'
            '    g->ports[id].kept = true;\n'
            '  }\n'
            '  drop_send(g->host_special[which]);',
        ),
        (
            '    id = e->port;\n'
            '    g->ports[id].srights++;\n'
            '  }\n'
            '  drop_send(g->tasks[t].registered[which]);',
            '    id = e->port;\n'
            '    g->ports[id].srights++;\n'
            '    g->ports[id].kept = true;\n'
            '  }\n'
            '  drop_send(g->tasks[t].registered[which]);',
        ),
        (
            '  if (r) {\n'
            '    drop_send(notifier);\n'
            '    return r;\n'
            '  }\n'
            '  m->sender_pid = 0;\n'
            '  m->sender_uid = m->sender_gid = 0;\n'
            '  m->sender_ruid = m->sender_rgid = 0;\n'
            '  m->sender_auid = -1;\n'
            '  m->sender_asid = 100000;\n'
            '  m->dest_right = right;',
            '  if (r) {\n'
            '    release_right(dest_id, right);\n'
            '    drop_send(notifier);\n'
            '    return r;\n'
            '  }\n'
            '  m->sender_pid = 0;\n'
            '  m->sender_uid = m->sender_gid = 0;\n'
            '  m->sender_ruid = m->sender_rgid = 0;\n'
            '  m->sender_auid = -1;\n'
            '  m->sender_asid = 100000;\n'
            '  hold_dest(m, dest_id, right);',
        ),
        (
            '          if (!send_err) {\n'
            '            m->dest_right = right == R_RECEIVE ? R_SEND : right;\n'
            '            enqueue(dest_id, m);\n'
            '          }',
            '          if (!send_err) {\n'
            '            m->dest_right = R_SEND;\n'
            '            if (right != R_RECEIVE) hold_dest(m, dest_id, right);\n'
            '            enqueue(dest_id, m);\n'
            '          } else if (right != R_RECEIVE) {\n'
            '            release_right(dest_id, right);\n'
            '          }',
        ),
    )

    # 8g. threads.cpp: release workqueue worker/manager count on bsdthread_terminate (iDroid #5188)
    patch_file(
        'threads.cpp',
        (
            '  uint64_t serving_wl = 0;\n'
            '  bool constrained = false;',
            '  uint64_t serving_wl = 0;\n'
            '  bool is_manager = false;\n'
            '  bool constrained = false;',
        ),
        (
            '      if (w.serving_wl != ~0ull) {\n'
            '        bool expected = false;\n'
            '        if (!g_manager_busy.compare_exchange_strong(expected, true)) {\n'
            '          // The busy manager rescans when it finishes; this request is spent (left set,\n'
            '          // it would swallow every later manager request).\n'
            '          g_kevent_requested[1].store(false);\n'
            '          return false;\n'
            '        }\n'
            '      }\n'
            '      const_cast<Worker&>(w).serving_wl = ~0ull;  // marks the manager thread\n'
            '      g_kevent_requested[1].store(false);\n'
            '      n = kevent::workq_collect(changes, nchanges, list, data, kKeventDataSize, &left, true);\n'
            '      if (n <= 0) {\n'
            '        const_cast<Worker&>(w).serving_wl = 0;',
            '      if (!w.is_manager) {\n'
            '        bool expected = false;\n'
            '        if (!g_manager_busy.compare_exchange_strong(expected, true)) {\n'
            '          g_kevent_requested[1].store(false);\n'
            '          return false;\n'
            '        }\n'
            '      }\n'
            '      const_cast<Worker&>(w).serving_wl = ~0ull;\n'
            '      const_cast<Worker&>(w).is_manager = true;\n'
            '      g_kevent_requested[1].store(false);\n'
            '      n = kevent::workq_collect(changes, nchanges, list, data, kKeventDataSize, &left, true);\n'
            '      if (n <= 0) {\n'
            '        const_cast<Worker&>(w).serving_wl = 0;\n'
            '        const_cast<Worker&>(w).is_manager = false;',
        ),
        (
            '    w->serving_wl = 0;\n'
            '    while (true) {\n'
            '      park_until_request(w);',
            '    w->serving_wl = 0;\n'
            '    w->is_manager = false;\n'
            '    while (true) {\n'
            '      park_until_request(w);',
        ),
        (
            '  if (gettid() == getpid()) {\n'
            '    // The main thread (dispatch_main): a host leader that exits turns the process into\n'
            '    // a zombie in /proc while its threads run on. Park it instead.\n'
            '    while (true) pause();\n'
            '  }\n'
            '  thread_retire();',
            '  if (gettid() == getpid()) {\n'
            '    while (true) pause();\n'
            '  }\n'
            '  if (c.th && c.th->thread_port) {\n'
            '    bool was_manager = false;\n'
            '    {\n'
            '      Hold h(g_wq_lock);\n'
            '      for (int i = 0; i < g_nworkers; ++i) {\n'
            '        Worker* w = g_workers[i];\n'
            '        if (w->port != c.th->thread_port) continue;\n'
            '        was_manager = w->is_manager;\n'
            '        w->is_manager = false;\n'
            '        w->serving_wl = 0;\n'
            '        if (w->constrained) {\n'
            '          --g_constrained;\n'
            '          w->constrained = false;\n'
            '        }\n'
            '        g_workers[i] = g_workers[--g_nworkers];\n'
            '        delete w;\n'
            '        for (int p = 0; p < g_npending; ++p) {\n'
            '          bool constrained = is_constrained(g_pending[p]);\n'
            '          if (constrained && g_constrained >= max_constrained_workers()) continue;\n'
            '          Request rq = g_pending[p];\n'
            '          for (int k = p + 1; k < g_npending; ++k) g_pending[k - 1] = g_pending[k];\n'
            '          --g_npending;\n'
            '          start_worker(rq);\n'
            '          break;\n'
            '        }\n'
            '        break;\n'
            '      }\n'
            '    }\n'
            '    if (was_manager) {\n'
            '      g_manager_busy.store(false, std::memory_order_release);\n'
            '      if (kevent::workq_pending(true)) kevent_request(true);\n'
            '    }\n'
            '  }\n'
            '  thread_retire();',
        ),
    )

    # 8h. bsd_net.cpp: DNS 3x retries + ETIMEDOUT (Carryseed 123a7d317d) +
    #     NECP DNSAgent (Carryseed 84f465c9e7 so NWPath.supportsDNS is true)
    if flag('V28_DNS_NET', '0'):
        patch_file(
            'bsd_net.cpp',
        (
            'size_t necp_result(const uint8_t* id, bool up, uint8_t* out) {\n'
            '  size_t n = 0;\n'
            '  auto put = [&](uint8_t type, const void* value, uint32_t length) {\n'
            '    out[n] = type;\n'
            '    memcpy(out + n + 1, &length, 4);\n'
            '    memcpy(out + n + 5, value, length);\n'
            '    n += 5 + length;\n'
            '  };\n'
            '  auto put32 = [&](uint8_t type, uint32_t value) { put(type, &value, 4); };\n'
            '  put32(7, up ? 0x24u : 0u);  // FLAGS: HAS_IPV4 | SATISFIED\n'
            '  put(1, id, 16);             // CLIENT_ID\n'
            '  put32(2, 1);                // POLICY_RESULT: pass\n'
            '  if (up) {\n'
            '    put32(5, kInterfaceIndex);  // INTERFACE_INDEX\n'
            '    put32(10, 1500);            // EFFECTIVE_MTU\n'
            '    const uint32_t iface[2] = {1, kInterfaceIndex};  // INTERFACE: generation, index\n'
            '    put(8, iface, sizeof iface);\n'
            '  }\n'
            '  return n;\n'
            '}\n'
            'constexpr size_t kNecpResultMax = 3 * 5 + 16 + 4 + 4 + 3 * 5 + 4 + 4 + 8;',
            'constexpr uint8_t kDnsAgent[16] = {0x63, 0x61, 0x72, 0x72, 0x79, 0x73, 0x44, 0x4e,\n'
            '                                   0x93, 0x41, 0x67, 0x65, 0x6e, 0x74, 0x00, 0x01};\n'
            'constexpr char kDnsAgentData[] =\n'
            '    "<?xml version=\\"1.0\\" encoding=\\"UTF-8\\"?>"\n'
            '    "<!DOCTYPE plist PUBLIC \\"-//Apple//DTD PLIST 1.0//EN\\" \\"http://www.apple.com/DTDs/PropertyList-1.0.dtd\\">"\n'
            '    "<plist version=\\"1.0\\"><dict><key>Class</key><integer>0</integer><key>Protocol</key><integer>0</integer>"\n'
            '    "<key>InterfaceName</key><string>en0</string>"\n'
            '    "<key>NameServers</key><array><string>127.0.0.1</string></array></dict></plist>";\n'
            'struct NetAgent {\n'
            '  uint8_t uuid[16];\n'
            '  char domain[32], type[32], description[128];\n'
            '  uint32_t flags, data_size;\n'
            '};\n'
            'static_assert(sizeof(NetAgent) == 216);\n'
            '\n'
            'size_t necp_result(const uint8_t* id, bool up, uint8_t* out) {\n'
            '  size_t n = 0;\n'
            '  auto put = [&](uint8_t type, const void* value, uint32_t length) {\n'
            '    out[n] = type;\n'
            '    memcpy(out + n + 1, &length, 4);\n'
            '    memcpy(out + n + 5, value, length);\n'
            '    n += 5 + length;\n'
            '  };\n'
            '  auto put32 = [&](uint8_t type, uint32_t value) { put(type, &value, 4); };\n'
            '  put32(7, up ? 0x24u : 0u);  // FLAGS: HAS_IPV4 | SATISFIED\n'
            '  put(1, id, 16);             // CLIENT_ID\n'
            '  put32(2, 1);                // POLICY_RESULT: pass\n'
            '  if (up) {\n'
            '    put32(5, kInterfaceIndex);  // INTERFACE_INDEX\n'
            '    put32(10, 1500);            // EFFECTIVE_MTU\n'
            '    uint8_t agent[20] = {1};    // NETAGENT: generation, uuid\n'
            '    memcpy(agent + 4, kDnsAgent, sizeof kDnsAgent);\n'
            '    put(6, agent, sizeof agent);\n'
            '    const uint32_t iface[2] = {1, kInterfaceIndex};  // INTERFACE: generation, index\n'
            '    put(8, iface, sizeof iface);\n'
            '  }\n'
            '  return n;\n'
            '}\n'
            'constexpr size_t kNecpResultMax = 3 * 5 + 16 + 4 + 4 + 4 * 5 + 4 + 4 + 20 + 8;',
        ),
        (
            '  if (a[1] == 9) {  // COPY_INTERFACE',
            '  if (a[1] == 8) {  // COPY_AGENT\n'
            '    if (!a[2] || a[3] != sizeof kDnsAgent || !a[4] || !size) return Sys::fail(d::EINVAL_);\n'
            '    if (memcmp(id, kDnsAgent, sizeof kDnsAgent)) return Sys::fail(d::ENOENT_);\n'
            '    NetAgent agent{};\n'
            '    constexpr size_t data_size = sizeof kDnsAgentData - 1;\n'
            '    if (size < sizeof agent + data_size) return Sys::fail(d::EINVAL_);\n'
            '    memcpy(agent.uuid, kDnsAgent, sizeof kDnsAgent);\n'
            '    strcpy(agent.domain, "SystemConfig");\n'
            '    strcpy(agent.type, "DNSAgent");\n'
            '    strcpy(agent.description, "DNS Agent");\n'
            '    agent.flags = 3;\n'
            '    agent.data_size = data_size;\n'
            '    memcpy(buf, &agent, sizeof agent);\n'
            '    memcpy(buf + sizeof agent, kDnsAgentData, data_size);\n'
            '    return Sys::ok();\n'
            '  }\n'
            '  if (a[1] == 9) {  // COPY_INTERFACE',
        ),
        (
            'void resolve4_linux_dns(const char* name, size_t name_len, uint8_t* out, size_t cap, size_t* len) {\n'
            '  // A fully qualified name can have a final dot after its 253 characters.\n'
            '  if (name_len && name[name_len - 1] == \'.\') --name_len;\n'
            '  if (cap < 4 || name_len == 0 || name_len > 253) return;\n'
            '  char host[256];\n'
            '  memcpy(host, name, name_len);\n'
            '  host[name_len] = 0;\n'
            '  in_addr literal{};\n'
            '  if (inet_pton(AF_INET, host, &literal) == 1) {\n'
            '    memcpy(out, &literal, 4);\n'
            '    *len = 4;\n'
            '    return;\n'
            '  }',
            'bool resolve4_linux_dns(const char* name, size_t name_len, uint8_t* out, size_t cap, size_t* len) {\n'
            '  if (name_len && name[name_len - 1] == \'.\') --name_len;\n'
            '  if (cap < 4 || name_len == 0 || name_len > 253) return true;\n'
            '  char host[256];\n'
            '  memcpy(host, name, name_len);\n'
            '  host[name_len] = 0;\n'
            '  in_addr literal{};\n'
            '  if (inet_pton(AF_INET, host, &literal) == 1) {\n'
            '    memcpy(out, &literal, 4);\n'
            '    *len = 4;\n'
            '    return true;\n'
            '  }',
        ),
        (
            '  if (nservers == 0) return;\n'
            '\n'
            '  uint8_t pkt[512];\n'
            '  uint16_t txid = 0;\n'
            '  if (!fill_random(reinterpret_cast<uint8_t*>(&txid), sizeof txid)) return;',
            '  if (nservers == 0) return false;\n'
            '\n'
            '  uint8_t pkt[512];\n'
            '  uint16_t txid = 0;\n'
            '  if (!fill_random(reinterpret_cast<uint8_t*>(&txid), sizeof txid)) return false;',
        ),
        (
            '    if (l > 63 || qlen + 1 + l + 5 > sizeof pkt) return;',
            '    if (l > 63 || qlen + 1 + l + 5 > sizeof pkt) return true;',
        ),
        (
            '  for (int s = 0; s < nservers && *len == 0; ++s) {\n'
            '    int fd = socket(servers[s].family, SOCK_DGRAM | SOCK_CLOEXEC, 0);\n'
            '    if (fd < 0) continue;\n'
            '    timeval tv{3, 0};',
            '  bool answered = false;\n'
            '  for (int ask = 0; ask < 3 * nservers && !answered; ++ask) {\n'
            '    const int s = ask % nservers;\n'
            '    int fd = socket(servers[s].family, SOCK_DGRAM | SOCK_CLOEXEC, 0);\n'
            '    if (fd < 0) continue;\n'
            '    timeval tv{ask < nservers ? 1 : 3, 0};',
        ),
        (
            '    if ((resp[3] & 0x0f) != 0) continue;  // RCODE != NOERROR\n'
            '    uint16_t qd = static_cast<uint16_t>((resp[4] << 8) | resp[5]);\n'
            '    uint16_t an = static_cast<uint16_t>((resp[6] << 8) | resp[7]);\n'
            '    if (qd != 1 || !question_matches(resp, rlen)) continue;',
            '    if ((resp[3] & 0x0f) == 3) return true;  // NXDOMAIN\n'
            '    if ((resp[3] & 0x0f) != 0) continue;\n'
            '    uint16_t qd = static_cast<uint16_t>((resp[4] << 8) | resp[5]);\n'
            '    uint16_t an = static_cast<uint16_t>((resp[6] << 8) | resp[7]);\n'
            '    if (qd != 1 || !question_matches(resp, rlen)) continue;\n'
            '    answered = true;',
        ),
        (
            '      off += rdlen;\n'
            '    }\n'
            '  }\n'
            '}',
            '      off += rdlen;\n'
            '    }\n'
            '  }\n'
            '  return answered;\n'
            '}',
        ),
        (
            '  if (!used_android_dns) {\n'
            '    resolve4_linux_dns(name, a[5], gp<uint8_t>(a[2]), cap, len);\n'
            '  }\n'
            '  return Sys::ok();',
            '  if (!used_android_dns) {\n'
            '    if (!resolve4_linux_dns(name, a[5], gp<uint8_t>(a[2]), cap, len))\n'
            '      return Sys::fail(d::ETIMEDOUT_);\n'
            '  }\n'
            '  return Sys::ok();',
        ),
    )

    # 8i. iokit.cpp: fast-retire superseded evented swaps when not on host display (iDroid #4899)
    patch_file(
        'iokit.cpp',
        (
            'void* show_swaps(void*) {\n'
            '  std::vector<SwapEvent> shown;  // the signals of the swap on the glass\n'
            '  bool settle = false;\n'
            '  for (;;) {\n'
            '    Swap swap;\n'
            '    {',
            'void* show_swaps(void*) {\n'
            '  constexpr uint64_t kHiddenRetryIntervalMs = 100;\n'
            '  std::vector<SwapEvent> shown;  // the signals of the swap on the glass\n'
            '  bool settle = false;\n'
            '  uint64_t last_present_ms = 0;\n'
            '  for (;;) {\n'
            '    Swap swap;\n'
            '    bool superseded_evented = false;\n'
            '    {',
        ),
        (
            '      swap = std::move(g_swaps.front());\n'
            '      g_swaps.pop_front();\n'
            '    }\n'
            '    if (swap.blank) {\n'
            '      // The GPU\'s host shows the surface no longer, so the compositor may let go of it.\n'
            '      if (g_front_on_host.exchange(false)) gpu::present_surface(0);\n'
            '      continue;\n'
            '    }',
            '      swap = std::move(g_swaps.front());\n'
            '      g_swaps.pop_front();\n'
            '      if (!swap.blank && !g_front_on_host.load(std::memory_order_acquire) &&\n'
            '          (!swap.waits.empty() || !swap.signals.empty()) && !g_swaps.empty() &&\n'
            '          !g_swaps.front().blank && g_swaps.front().surface != 0 &&\n'
            '          last_present_ms != 0 && frames_now_ms() - last_present_ms < kHiddenRetryIntervalMs) {\n'
            '        superseded_evented = true;\n'
            '      }\n'
            '    }\n'
            '    if (swap.blank) {\n'
            '      last_present_ms = 0;\n'
            '      if (g_front_on_host.exchange(false)) gpu::present_surface(0);\n'
            '      continue;\n'
            '    }\n'
            '    if (superseded_evented) {\n'
            '      for (const SwapEvent& e : shown) gpu::event_signal(e.name, e.value);\n'
            '      shown.clear();\n'
            '      for (const SwapEvent& e : swap.waits)\n'
            '        gpu::event_wait(e.name, e.value, kSwapWaitMs);\n'
            '      for (const SwapEvent& e : swap.signals) gpu::event_signal(e.name, e.value);\n'
            '      if (swap.held) iosurface::unhold(swap.surface);\n'
            '      continue;\n'
            '    }',
        ),
        (
            '    settle = true;\n'
            '  }\n'
            '  return nullptr;',
            '    last_present_ms = frames_now_ms();\n'
            '    settle = true;\n'
            '  }\n'
            '  return nullptr;',
        ),
    )
    applied.append('V28_STABILITY')

print(f"Applied v28-ikernel ({', '.join(applied)}) to {src}")
