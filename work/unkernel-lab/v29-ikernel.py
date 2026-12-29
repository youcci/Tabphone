# SPDX-License-Identifier: GPL-3.0-or-later
"""Tabphone v29. Apply to a fresh post-v28 Carryseed staging tree."""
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
            raise ValueError(f'{name}: expected one v28 anchor for {old[:120]!r}')
        source = source.replace(old, new, 1)
    path.write_text(source)


def section(name, begin, end):
    source = (kernel / name).read_text()
    if source.count(begin) != 1 or source.count(end) != 1:
        raise ValueError(f'{name}: ambiguous v28 section {begin!r} .. {end!r}')
    return source[source.index(begin):source.index(end)]


if enabled('V29_MAIN_THREAD_PIN', '0'):
    # Keep the actual v12/v13 classification and fallback masks in the selector
    # used by both exec and fork. A worker can be the sole survivor of either.
    from textwrap import dedent, indent

    old = section('proc.cpp', '    // Tabphone v12 OS-level compositor',
                  '\n  }\n\n  ILOG(kLoad, "exec %s: fd0')
    policy = section('proc.cpp', '      const unsigned long all_mask =',
                     '      if (syscall(SYS_sched_setaffinity,')
    split = '''      if (ncpu >= 12) {
        if (is_bb) return {1ul << 2, 0x0018ul};
        if (is_sb) return {1ul << 5, 0x00c0ul};
        if (is_app) return {1ul << 8, 0x0e00ul};
      }
'''
    anchor = '      unsigned long mask = all_mask;'
    if policy.count(anchor) != 1:
        raise ValueError('missing v13 affinity policy')
    policy = policy.replace(anchor, split + anchor)
    (kernel / 'v29_affinity.h').write_text('''// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <cstring>
#include <string_view>

namespace idroid::threads {
struct Affinity {
  unsigned long main, workers;  // zero means inherit
};

inline Affinity affinity_for(long ncpu, const char* path_buf) {
  if (ncpu < 8) return {};
  const char* base = strrchr(path_buf, '/');
  const std::string_view program(base ? base + 1 : path_buf);
  const bool extension = strstr(path_buf, ".appex/");
''' + indent(dedent(policy), '  ') + '''  return {mask, 0};
}
}  // namespace idroid::threads
''')
    patch('proc.cpp',
          (old, '    threads::apply_main_affinity(path_buf);'),
          ('  trap::necp_reset(trap::NecpReset::Fork);',
           '  threads::apply_main_affinity(g_exe_path);\n  trap::necp_reset(trap::NecpReset::Fork);'))
    patch('threads.h',
          ('#include <ucontext.h>', '#include <ucontext.h>\n#include <pthread.h>'),
          ('extern Registration g_reg;', '''extern Registration g_reg;

void apply_main_affinity(const char* path);
int create_worker(pthread_t* t, const pthread_attr_t* attr, void* (*run)(void*), void* arg);'''))
    patch('threads.cpp',
          ('#include "threads.h"', '#include "threads.h"\n#include "v29_affinity.h"'),
          ('Registration g_reg;', '''Registration g_reg;

namespace {
// musl counts the calling thread's allowed CPUs. Read once before any pin,
// so a child of a single-CPU main thread still sees the original topology.
const long g_online_cpus = sysconf(_SC_NPROCESSORS_ONLN);
std::atomic<unsigned long> g_worker_mask{0};

bool bind_current(unsigned long mask) {
  return syscall(SYS_sched_setaffinity, 0, sizeof(mask), &mask) == 0;
}

struct WorkerStart {
  void* (*run)(void*);
  void* arg;
  unsigned long mask;
};

void* start_bound_worker(void* arg) {
  const WorkerStart start = *static_cast<WorkerStart*>(arg);
  delete static_cast<WorkerStart*>(arg);
  if (!bind_current(start.mask)) ILOG(kLoad, "v29 worker affinity hint failed");
  return start.run(start.arg);
}
}  // namespace

void apply_main_affinity(const char* path) {
  Affinity cpus = affinity_for(g_online_cpus, path);
  if (cpus.main && !bind_current(cpus.main)) {
    // A restricted cpuset may exclude the preferred CPU. Fall back to the cluster.
    if (!cpus.workers || !bind_current(cpus.main | cpus.workers))
      ILOG(kLoad, "affinity hint failed for %s", path);
    cpus.workers = 0;
  }
  g_worker_mask.store(cpus.workers, std::memory_order_relaxed);
}

// Covers the Darwin pthread and workqueue entry point as well as helpers
// such as show_swaps and timer_main, which otherwise inherit the main CPU.
int create_worker(pthread_t* t, const pthread_attr_t* attr, void* (*run)(void*), void* arg) {
  const unsigned long mask = g_worker_mask.load(std::memory_order_relaxed);
  if (!mask) return pthread_create(t, attr, run, arg);
  auto* start = new (std::nothrow) WorkerStart{run, arg, mask};
  if (!start) return EAGAIN;
  const int result = pthread_create(t, attr, start_bound_worker, start);
  if (result) delete start;
  return result;
}'''))
    patch('signals.cpp',
          ('#include "signals.h"', '#include "signals.h"\n#include "threads.h"'),
          ('  int r = pthread_create(t, attr, main, arg);',
           '  int r = threads::create_worker(t, attr, main, arg);'))


if enabled('V29_TIMER_HEAP'):
    # Reuse v28's bounded array and per-knote index. Keep all comparisons in
    # Mach ticks, separate from the monotonic nanosecond futex wake estimate.
    old_list = section('kevent.cpp', 'void timer_list_add(int i) {', 'uint64_t ns_to_abs(uint64_t ns) {')
    scan = section('kevent.cpp', '      for (int t = 0; t < g_ntimer_knotes; ++t) {',
                   '      g_timer_next_deadline = next;')
    heap = '''// Indexed min-heap of armed timers. All operations run under KevHold.
// g_ntimer_knotes is the active count and the root is the exact minimum.
uint64_t timer_deadline(int pos) {
  return g_knotes[g_timer_knotes[pos]].deadline;
}

void timer_place(int pos, int i) {
  g_timer_knotes[pos] = static_cast<int16_t>(i);
  g_knotes[i].timer_pos = static_cast<int16_t>(pos);
}

// Fill a hole after insertion, key change or removal. Move in at most one direction.
void timer_fix(int pos, int i) {
  const uint64_t deadline = g_knotes[i].deadline;
  while (pos && timer_deadline((pos - 1) / 2) > deadline) {
    int parent = (pos - 1) / 2;
    timer_place(pos, g_timer_knotes[parent]);
    pos = parent;
  }
  while (2 * pos + 1 < g_ntimer_knotes) {
    int child = 2 * pos + 1;
    if (child + 1 < g_ntimer_knotes && timer_deadline(child + 1) < timer_deadline(child)) ++child;
    if (timer_deadline(child) >= deadline) break;
    timer_place(pos, g_timer_knotes[child]);
    pos = child;
  }
  timer_place(pos, i);
}

void timer_list_remove(int i) {
  const int pos = g_knotes[i].timer_pos;
  if (pos < 0) return;
  g_knotes[i].timer_pos = -1;
  const int last = --g_ntimer_knotes;
  if (pos != last) timer_fix(pos, g_timer_knotes[last]);
}

void timer_update(int i) {
  const Knote& k = g_knotes[i];
  // v28 lets a disabled timer fire once, then parks it until timer_set.
  if (!k.deadline || (!k.enabled && k.fired)) {
    timer_list_remove(i);
    return;
  }
  // At most one entry per live knote, with exactly kMaxKnotes slots.
  timer_fix(k.timer_pos < 0 ? g_ntimer_knotes++ : k.timer_pos, i);
}

'''
    dispatch = '''// O(1) until a timer expires. The workloop watchdog and NECP have
// independent deadlines and still run even when this heap is empty.
uint64_t dispatch_timers(uint64_t now) {
  if (!g_ntimer_knotes) return UINT64_MAX;
  if (now < timer_deadline(0)) return timer_deadline(0);
  int deferred = kMaxKnotes;
  do {
    const int i = g_timer_knotes[0];
    Knote& k = g_knotes[i];
    if (k.interval) {
      uint64_t missed = (now - k.deadline) / k.interval + 1;
      k.fired += static_cast<int64_t>(missed);
      k.deadline += missed * k.interval;
    } else {
      k.fired += 1;
      k.deadline = 0;
    }
    if (k.enabled && k.deadline && k.deadline <= now) {
      // A huge guest interval wrapped. Preserve v28's single activation
      // per pass, without spinning under g_lock or starving other timers.
      // Each removal frees one slot at the far end of the same array.
      timer_list_remove(i);
      g_timer_knotes[--deferred] = static_cast<int16_t>(i);
    } else {
      timer_update(i);
    }
    activate(i);
  } while (g_ntimer_knotes && timer_deadline(0) <= now);
  while (deferred < kMaxKnotes) timer_update(g_timer_knotes[deferred++]);
  return g_ntimer_knotes ? timer_deadline(0) : UINT64_MAX;
}

'''
    patch('kevent.cpp',
          (old_list, heap),
          ('void* timer_main(void*) {', dispatch + 'void* timer_main(void*) {'),
          (scan, '      next = dispatch_timers(now);\n'),
          ('void timer_set(Knote& k) {', 'void timer_set(int i) {\n  Knote& k = g_knotes[i];'),
          ('  k.fired = 0;\n  if (k.deadline) {', '  k.fired = 0;\n  timer_update(i);\n  if (k.deadline) {'),
          ('        timer_list_add(i);\n        timer_set(k);', '        timer_set(i);'),
          ('    timer_set(k);', '    timer_set(i);'))


if enabled('V29_IPC_FAST'):
    # Allocate only the needed trailing bytes in the same process-shared
    # arena block. A fixed array in Msg would inflate every descriptor,
    # header-only notification and large message to the 512-byte size class.
    patch('ipc.cpp',
          ('struct NotifyRef {', '''// Only copyin_msg's small simple messages have trailing storage.
uint8_t* inline_body(Msg* m) { return reinterpret_cast<uint8_t*>(m + 1); }

void free_body(Msg* m) {
  if (m->body && m->body != inline_body(m)) shm::free(m->body);
}

struct NotifyRef {'''),
          ('  shm::free(m->body);\n  shm::free(m);', '  free_body(m);\n  shm::free(m);'),
          ('  if (m->body) shm::free(m->body);', '  free_body(m);'),
          ('''  Msg* m = shm::make<Msg>();
  m->bits = bits & 0x80000000u;''', '''  constexpr uint32_t kComplex = 0x80000000u;
  const bool small = !(bits & kComplex) && size > 24 && size <= 256;
  Msg* m = static_cast<Msg*>(shm::alloc(sizeof(Msg) + (small ? size - 24 : 0)));
  m->bits = bits & kComplex;'''),
          ('    m->body = static_cast<uint8_t*>(shm::alloc(m->body_len));',
           '    m->body = small ? inline_body(m) : static_cast<uint8_t*>(shm::alloc(m->body_len));'))


if enabled('V29_HID_DIAG', '0'):
    # The client advances IODataQueue.head directly. Reconstruct the unread
    # entries from a snapshot under the producer lock, including the wrap marker.
    (kernel / 'v29_diag.h').write_text('''// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <atomic>
#include <cstdint>
#include <cstring>

namespace idroid::diag {
inline std::atomic<uint64_t> inputs{0}, enqueued{0}, timeouts{0}, slow_swaps{0};
inline std::atomic<uint64_t> last_hid{0}, last_swap{0};

inline bool allow(std::atomic<uint64_t>& last, uint64_t now) {
  uint64_t prev = last.load(std::memory_order_relaxed);
  return (!prev || now >= prev + 1000000000ull) &&
         last.compare_exchange_strong(prev, now, std::memory_order_relaxed);
}

struct HidSample {
  uint32_t depth = 0;
  uint64_t oldest = 0;  // Mach ticks from the first unread HidEventHeader
};

inline HidSample sample(const uint32_t* queue, uint32_t capacity) {
  if (!queue) return {};
  uint32_t pos = __atomic_load_n(queue + 1, __ATOMIC_ACQUIRE);
  const uint32_t tail = __atomic_load_n(queue + 2, __ATOMIC_ACQUIRE);
  if (pos > capacity || tail > capacity) return {};
  const auto* entries = reinterpret_cast<const uint8_t*>(queue + 3);
  HidSample result;
  bool wrapped = false;
  while (pos != tail) {
    const uint32_t left = capacity - pos;
    uint32_t size = 0;
    if (left >= 4) memcpy(&size, entries + pos, 4);
    if (left < 4 || size > left - 4) {
      // The old tail stores the next entry's length if there was room for it.
      if (wrapped || pos <= tail) return {};
      wrapped = true;
      pos = 0;
      continue;
    }
    if (size < 8 || (pos < tail && size + 4 > tail - pos)) return {};
    if (!result.depth) memcpy(&result.oldest, entries + pos + 4, 8);
    ++result.depth;
    pos += 4 + size;
  }
  return result;
}

inline uint64_t age_us(uint64_t now, uint64_t stamp) {
  return stamp && now > stamp ? (now - stamp) / 24 : 0;  // Mach clock at 24 MHz
}
}  // namespace idroid::diag
''')
    patch('hostlink.cpp',
          ('#include "hostlink.h"', '#include "hostlink.h"\n#include "v29_diag.h"'),
          ('    if (InputSink sink = g_sink.load()) sink(in);',
           '    diag::inputs.fetch_add(1, std::memory_order_relaxed);\n    if (InputSink sink = g_sink.load()) sink(in);'))
    swap_trace = '''diag::HidSample unread_hid();

struct SwapTrace {
  uint64_t taken = frames_now_ns();
  uint64_t wait_ns = 0, present_ns = 0;
  uint32_t timeouts = 0;

  bool wait(const SwapEvent& e) {
    const uint64_t start = frames_now_ns();
    const bool ok = gpu::event_wait(e.name, e.value, kSwapWaitMs);
    wait_ns += frames_now_ns() - start;
    if (!ok) ++timeouts;
    return ok;
  }

  void finish(const Swap& swap, bool fused) const {
    const uint64_t now = frames_now_ns();
    if (timeouts) diag::timeouts.fetch_add(timeouts, std::memory_order_relaxed);
    if (now - swap.queued_ns <= 200000000ull) return;
    diag::slow_swaps.fetch_add(1, std::memory_order_relaxed);
    if (!diag::allow(diag::last_swap, now)) return;
    const auto hid = unread_hid();
    // With fused kPresent the host returns a wait status and one combined
    // duration. event_wait_us counts only stand-alone event_wait calls.
    logf("v29 swap mono_ns=%llu id=%u queued_us=%llu event_wait_us=%llu present_us=%llu "
         "fused=%d swap_wait_timeout=%u timeouts=%llu slow_swaps=%llu hid_depth=%u oldest_us=%llu",
         (unsigned long long)now, swap.id, (unsigned long long)((taken - swap.queued_ns) / 1000),
         (unsigned long long)(wait_ns / 1000), (unsigned long long)(present_ns / 1000),
         fused, timeouts, (unsigned long long)diag::timeouts.load(std::memory_order_relaxed),
         (unsigned long long)diag::slow_swaps.load(std::memory_order_relaxed), hid.depth,
         (unsigned long long)diag::age_us(commpage::absolute_time(), hid.oldest));
  }
};

'''
    hid_trace = '''diag::HidSample unread_hid() {
  std::lock_guard<std::mutex> hold(g_hid_lock);
  diag::HidSample total;
  for (const auto& h : g_hid) {
    const auto q = diag::sample(h.queue, kHidQueueSize);
    total.depth += q.depth;
    if (q.oldest && (!total.oldest || q.oldest < total.oldest)) total.oldest = q.oldest;
  }
  return total;
}

void note_hid(const HidService& d) {
  const auto count = diag::enqueued.fetch_add(1, std::memory_order_relaxed) + 1;
  const auto q = diag::sample(d.queue, kHidQueueSize);
  if (q.depth <= 16) return;
  const uint64_t now = frames_now_ns();
  if (!diag::allow(diag::last_hid, now)) return;
  logf("v29 hid mono_ns=%llu node=%d usage=%x/%x hid_depth=%u oldest_us=%llu "
       "inputs=%llu enqueued=%llu swap_wait_timeouts=%llu",
       (unsigned long long)now, d.node, d.usage_page, d.usage, q.depth,
       (unsigned long long)diag::age_us(commpage::absolute_time(), q.oldest),
       (unsigned long long)diag::inputs.load(std::memory_order_relaxed), (unsigned long long)count,
       (unsigned long long)diag::timeouts.load(std::memory_order_relaxed));
}

'''
    patch('iokit.cpp',
          ('#include "iokit.h"', '#include "iokit.h"\n#include "v29_diag.h"'),
          ('void* show_swaps(void*) {', swap_trace + 'void* show_swaps(void*) {'),
          ('    if (superseded_evented) {', '    SwapTrace trace;\n    if (superseded_evented) {'),
          ('        gpu::event_wait(e.name, e.value, kSwapWaitMs);',
           '        trace.wait(e);\n      trace.finish(swap, false);'),
          ('      present(swap.id, swap.surface, true, &copied, swap.queued_ns,',
           '      const uint64_t start = frames_now_ns();\n      present(swap.id, swap.surface, true, &copied, swap.queued_ns,'),
          ('      if (fused_done && !fused_wait_ok && !swap.waits.empty())',
           '''      trace.present_ns = frames_now_ns() - start;
      if (fused_done && !fused_wait_ok && !swap.waits.empty()) ++trace.timeouts;
      if (fused_done && !fused_wait_ok && !swap.waits.empty())'''),
          ('        if (!gpu::event_wait(e.name, e.value, kSwapWaitMs))',
           '        if (!trace.wait(e))'),
          ('''      if (swap.surface) present(swap.id, swap.surface, true, &copied, swap.queued_ns);
    }''', '''      if (swap.surface) {
        const uint64_t start = frames_now_ns();
        present(swap.id, swap.surface, true, &copied, swap.queued_ns);
        trace.present_ns += frames_now_ns() - start;
      }
    }
    trace.finish(swap, fused_done);'''),
          ('  g_hid.clear();', '''  g_hid.clear();
  diag::inputs = diag::enqueued = diag::timeouts = diag::slow_swaps = 0;
  diag::last_hid = diag::last_swap = 0;'''),
          ('// IOSharedDataQueue::enqueue. Lock held.', hid_trace + '// IOSharedDataQueue::enqueue. Lock held.'),
          ('  __atomic_store_n(&d.queue[2], new_tail, __ATOMIC_RELEASE);',
           '  __atomic_store_n(&d.queue[2], new_tail, __ATOMIC_RELEASE);\n  note_hid(d);'))

print('Applied v29-ikernel to', kernel.parent)
