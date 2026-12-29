// SPDX-License-Identifier: GPL-3.0-or-later
// IKERNEL_TESTS=1 ./build-ikernel-v29.sh
// Exercise the staged implementations, including private timer/IPC functions.
// The two test executables separate real pthread startup from the scheduler
// stubs used to test a kqueue without launching a whole guest.
#include <cassert>
#include <cstdio>
#include <cstring>
#include <sys/wait.h>
#include <unistd.h>

#ifdef V29_TEST_PIN
#include <sched.h>
#include "threads.h"
#include "v29_affinity.h"

using namespace idroid::threads;

static constexpr char sb[] = "/System/Library/CoreServices/SpringBoard.app/SpringBoard";
static constexpr char bb[] = "/usr/libexec/backboardd";
static constexpr char app[] = "/Applications/Preferences.app/Preferences";
static constexpr char plugin[] = "/Applications/A.app/PlugIns/P.appex/P";

static void expect(long n, const char* path, unsigned long main, unsigned long workers) {
  const Affinity a = affinity_for(n, path);
  assert(a.main == main && a.workers == workers);
  if (a.workers) {
    assert(n >= 12 && !(a.main & a.workers));
    assert(!((a.main | a.workers) & 3));
  }
}

static unsigned long current_mask() {
  cpu_set_t set;
  assert(sched_getaffinity(0, sizeof set, &set) == 0);
  unsigned long result = 0;
  for (int i = 0; i < 64; ++i)
    if (CPU_ISSET(i, &set)) result |= 1ul << i;
  return result;
}

static void* worker(void*) {
  assert(current_mask() == 0xc0);
  const pid_t child = fork();
  assert(child >= 0);
  if (!child) {
    apply_main_affinity(sb);
    assert(current_mask() == 0x20);
    apply_main_affinity(app);
    assert(current_mask() == 0x100);
    apply_main_affinity("/sbin/launchd");
    assert((current_mask() & 0xfff) == 0xfff);
    _exit(0);
  }
  int status;
  assert(waitpid(child, &status, 0) == child && WIFEXITED(status) && !WEXITSTATUS(status));
  assert(current_mask() == 0xc0);
  return nullptr;
}

int main() {
  for (const char* path : {sb, bb, app, plugin, "/usr/sbin/logd", "/sbin/launchd"})
    expect(4, path, 0, 0);
  expect(8, bb, 0x06, 0);
  expect(8, sb, 0x18, 0);
  expect(8, app, 0x60, 0);
  expect(8, "/usr/sbin/logd", 0x80, 0);
  expect(8, plugin, 0x80, 0);
  expect(8, "/sbin/launchd", 0xff, 0);
  expect(11, app, 0x60, 0);
  for (int n : {12, 16}) {
    expect(n, bb, 4, 0x18);
    expect(n, sb, 0x20, 0xc0);
    expect(n, app, 0x100, 0xe00);
    expect(n, "/Applications/MobileTimer.app/MobileTimer", 0x100, 0xe00);
  }
  expect(16, plugin, 0xf002, 0);
  expect(16, "/usr/sbin/logd", 0xf002, 0);
  expect(16, "/sbin/launchd", 0xffff, 0);
  puts("PASS affinity selection at 4/8/11/12/16 CPUs");
  if ((current_mask() & 0xfff) == 0xfff) {
    apply_main_affinity(sb);
    assert(current_mask() == 0x20);
    pthread_t t;
    assert(create_worker(&t, nullptr, worker, nullptr) == 0);
    assert(pthread_join(t, nullptr) == 0);
    assert(current_mask() == 0x20);
    puts("PASS Linux worker, fork from worker and image reclassification");
  } else {
    puts("SKIP live affinity (requires CPUs 0..11 in the Docker cpuset)");
  }
}
#else

#include <sys/mman.h>
#include "kevent.cpp"
#include "ipc.cpp"
#include "v29_diag.h"

// External services outside the units under test. Fail on unexpected calls.
namespace idroid {
uint64_t clock_ticks = 100;
uint64_t commpage::absolute_time() { return clock_ticks; }
void threads::kevent_request(bool) { abort(); }
void threads::workloop_request(uint64_t, int32_t) { abort(); }
void fileport::port_gone(uint64_t) { abort(); }
void iosurface::port_gone(uint32_t) { abort(); }
void gpu::event_port_gone(uint64_t) { abort(); }
void memobj::port_gone(uint64_t) { abort(); }
void memobj::note_region(uint64_t, uint64_t) {}
int vm::map_anon(uint64_t* addr, uint64_t size, uint64_t, uint32_t, int) {
  *addr = reinterpret_cast<uint64_t>(malloc(size));
  assert(*addr);
  return 0;
}
int vm::deallocate(uint64_t, uint64_t) { abort(); }
proc::Cred& proc::cred() { static Cred c{501, 502, 0, 20, 21, 0}; return c; }
int32_t proc::asid() { return 45; }
int32_t trap::audit_auid_of(int32_t asid) { assert(asid == 45); return 99; }
}  // namespace idroid

namespace idroid::kevent {
static void arm(int i, int64_t ticks, uint16_t flags = 0) {
  Knote& k = g_knotes[i];
  if (!k.used) {
    k = {};
    attach_knote(i, 0);
    if (g_knote_end <= i) g_knote_end = i + 1;
  }
  k.kev.filter = EVFILT_TIMER;
  k.kev.flags = flags;
  k.kev.fflags = 0x100;  // NOTE_MACHTIME
  k.kev.data = ticks;
  k.active = false;
  k.enabled = !(flags & EV_DISABLE);
  timer_set(i);
}

static void check_heap() {
  int active = 0;
  for (int i = 0; i < g_knote_end; ++i) {
    const auto& k = g_knotes[i];
    const bool armed = k.used && k.deadline && (k.enabled || !k.fired);
    if (armed) {
      ++active;
      assert(k.timer_pos >= 0 && k.timer_pos < g_ntimer_knotes && g_timer_knotes[k.timer_pos] == i);
      if (k.timer_pos) assert(timer_deadline((k.timer_pos - 1) / 2) <= k.deadline);
    } else assert(k.timer_pos == -1);
  }
  assert(active == g_ntimer_knotes);
}

static void test_timers() {
  reset_after_fork();
  {
    KevHold h;
    g_kq_end = 1;
    g_kqs[0].used = true;
    g_kqs[0].fd = -1;
    assert(dispatch_timers(100) == UINT64_MAX);
    arm(0, 30);
    arm(1, 10);
    arm(2, 20, EV_ONESHOT);
    assert(dispatch_timers(109) == 110);
    arm(1, 50);
    assert(dispatch_timers(119) == 120);
    arm(0, 5);
    assert(dispatch_timers(104) == 105);
    detach_knote(0);
    assert(dispatch_timers(105) == 120);
    assert(dispatch_timers(120) == 150);
    assert(g_knotes[2].active && g_knotes[2].fired == 1 && g_knotes[2].timer_pos == -1);
    assert(dispatch_timers(262) == 300 && g_knotes[1].fired == 3);
    clock_ticks = 262;
    arm(1, 4, EV_DISABLE);
    assert(!g_knotes[1].active && !g_knotes[1].fired);
    assert(dispatch_timers(266) == UINT64_MAX && g_knotes[1].fired == 1);
    assert(dispatch_timers(300) == UINT64_MAX && g_knotes[1].fired == 1);
    clock_ticks = 300;
    arm(1, 8, EV_ENABLE);
    assert(dispatch_timers(308) == 316 && g_knotes[1].fired == 1);
    arm(2, -1);  // wrapping period cannot make dispatch spin or starve a peer
    arm(3, 5, EV_ONESHOT);
    assert(dispatch_timers(309) == 298 && g_knotes[3].fired == 1);
    check_heap();

    // Descending keys exercise every level. Make a non-root page inaccessible
    // to prove an early poll never walks the timer array.
    for (int i = 0; i < kMaxKnotes; ++i) arm(i, kMaxKnotes - i);
    check_heap();
    const size_t page = sysconf(_SC_PAGESIZE);
    const auto start = reinterpret_cast<uintptr_t>(g_timer_knotes);
    const auto middle = (start + page) & ~(page - 1);
    if (middle + page <= start + sizeof(g_timer_knotes)) {
      void* p = reinterpret_cast<void*>(middle);
      assert(mprotect(p, page, PROT_NONE) == 0);
      assert(dispatch_timers(300) == 301);
      assert(mprotect(p, page, PROT_READ | PROT_WRITE) == 0);
    }
    for (int i = 0; i < kMaxKnotes; i += 3) detach_knote(i);
    for (int i = 1; i < kMaxKnotes; i += 3) arm(i, i + 1);
    check_heap();
    dispatch_timers(10000);
    check_heap();
  }
  reset_after_fork();
  KevHold h;
  assert(!g_ntimer_knotes && !g_knote_end && dispatch_timers(10000) == UINT64_MAX);
  assert(g_timer_next_deadline == UINT64_MAX && g_timer_wake_mono_ns == UINT64_MAX);
  puts("PASS timer heap, guarded O(1) skip, rearm, missed periods, disable, overflow and fork reset");
}
}  // namespace idroid::kevent

namespace idroid::ipc {
static uint32_t word(const uint8_t* p) {
  uint32_t value;
  memcpy(&value, p, sizeof value);
  return value;
}

static void test_ipc() {
  shm::init();
  init(77);
  const uint32_t name = port_allocate(1);
  const uint32_t dest = entry(name)->port;
  constexpr uint32_t complex = 0x80000000u;
  constexpr uint64_t audit = 3ull << 24;
  uint8_t in[512]{}, out[600]{};
  uint32_t size;
  Msg* m;
  assert(copyin_msg(in, 23, 0, 0, 1, &m) == MACH_SEND_INVALID_DATA);
  assert(copyin_msg(in, 48, 0, 0xdeadbeef, 1, &m) == MACH_SEND_INVALID_RIGHT);
  for (uint32_t len : {24u, 25u, 255u, 256u, 257u, 512u}) {
    assert(copyin_msg(in, len, 0, 0, 1, &m) == MACH_MSG_SUCCESS);
    assert(m->body_len == len - 24);
    assert((m->body == inline_body(m)) == (len > 24 && len <= 256));
    if (len == 24) assert(!m->body);
    destroy_msg(m);
  }
  // Even with zero descriptors, the complex bit forces separate storage.
  assert(!copyin_msg(in, 64, complex, 0, 1, &m));
  assert(m->body_len == 36 && m->body != inline_body(m) && m->descs);
  destroy_msg(m);

  // One OOL descriptor and four trailing body bytes.
  uint8_t data[] = {7, 4, 3, 2};
  uint64_t addr = reinterpret_cast<uint64_t>(data);
  in[24] = 1;
  memcpy(in + 28, &addr, 8);
  in[39] = 1;
  in[40] = sizeof data;
  in[44] = 11;
  assert(!copyin_msg(in, 48, complex, 0, 2, &m));
  assert(m->ndesc == 1 && m->body != inline_body(m));
  enqueue(dest, m);
  assert(!receive_into(name, 0, reinterpret_cast<uint64_t>(out), sizeof out, &size));
  memcpy(&addr, out + 28, 8);
  assert(size == 48 && out[44] == 11 && !memcmp(reinterpret_cast<void*>(addr), data, sizeof data));
  free(reinterpret_cast<void*>(addr));

  // Receive-too-large retries leave the inline message queued, or destroy
  // it without freeing the interior pointer if MACH_RCV_LARGE is absent.
  assert(!copyin_msg(in, 256, 0, 0, 3, &m));
  enqueue(dest, m);
  assert(receive_into(name, 4, reinterpret_cast<uint64_t>(out), 32, &size) == MACH_RCV_TOO_LARGE);
  assert(g->ports[dest].head == m && size == 264);
  assert(receive_into(name, 0, reinterpret_cast<uint64_t>(out), 32, &size) == MACH_RCV_TOO_LARGE);
  assert(!g->ports[dest].head);

  constexpr unsigned count = 100000, batch = 100;
  for (unsigned base = 0; base < count; base += batch) {
    for (unsigned id = base; id < base + batch; ++id) {
      const uint32_t len = id % 4 == 0 ? 257 : id % 4 == 1 ? 256 : 32 + id % 224;
      memset(in, static_cast<uint8_t>(id), len);
      assert(!copyin_msg(in, len, 0, 0, id, &m));
      assert((m->body == inline_body(m)) == (len <= 256));
      ++g->ports[dest].srights;
      hold_dest(m, dest, R_SEND);
      enqueue(dest, m);
    }
    assert(g->ports[dest].count == batch && g->ports[dest].srights == batch);
    for (unsigned id = base; id < base + batch; ++id) {
      memset(out, 0xff, sizeof out);
      assert(!receive_into(name, audit, reinterpret_cast<uint64_t>(out), sizeof out, &size));
      assert(word(out + 20) == id && word(out + 4) == size && word(out + 12) == name);
      for (uint32_t j = 24; j < size; ++j) assert(out[j] == static_cast<uint8_t>(id));
      const int32_t token[] = {99, 502, 21, 501, 20, 77, 45, 1};
      assert(word(out + size + 4) == 52 && word(out + size + 8) == id + 1);
      assert(!memcmp(out + size + 20, token, sizeof token) && out[size + 52] == 0xff);
    }
    const Port& p = g->ports[dest];
    assert(!p.count && !p.srights && !p.head && !p.tail);
  }
  // The receiving process must still see the inline bytes after the sending
  // host process exits. Both use the same inherited shared Mach tables.
  const pid_t child = fork();
  assert(child >= 0);
  if (!child) {
    memset(in, 0x7b, 256);
    {
      IpcHold h;
      assert(!copyin_msg(in, 256, 0, 0, 123, &m));
      enqueue(dest, m);
    }
    _exit(0);
  }
  int status;
  assert(waitpid(child, &status, 0) == child && WIFEXITED(status) && !WEXITSTATUS(status));
  assert(!receive_into(name, 0, reinterpret_cast<uint64_t>(out), sizeof out, &size));
  assert(size == 256 && word(out + 20) == 123 && out[24] == 0x7b && out[255] == 0x7b);
  puts("PASS shared Mach IPC, OOL, destruction, FIFO, trailers and destination rights (100000 messages)");
}
}  // namespace idroid::ipc

static void test_hid() {
  using namespace idroid::diag;
  uint32_t queue[3 + 64]{};
  auto* bytes = reinterpret_cast<uint8_t*>(queue + 3);
  auto put = [&](unsigned pos, uint32_t len, uint64_t when) {
    memcpy(bytes + pos, &len, 4);
    memcpy(bytes + pos + 4, &when, 8);
  };
  assert(!sample(queue, 256).depth);
  for (unsigned i = 0; i < 17; ++i) put(12 * i, 8, 24 * (i + 1));
  queue[2] = 204;
  auto s = sample(queue, 256);
  assert(s.depth == 17 && age_us(264, s.oldest) == 10);
  queue[1] = 12;
  assert(sample(queue, 256).depth == 16);
  queue[1] = 228;
  queue[2] = 28;
  put(228, 16, 48);
  queue[3 + 62] = 24;  // wrap marker
  put(0, 24, 72);
  s = sample(queue, 256);
  assert(s.depth == 2 && s.oldest == 48);
  queue[1] = 256;
  assert(sample(queue, 256).depth == 1);
  queue[1] = 257;
  assert(!sample(queue, 256).depth);
  queue[1] = 0;
  queue[3] = UINT32_MAX;
  assert(!sample(queue, 256).depth);
  assert(allow(last_swap, 100) && !allow(last_swap, 200) && allow(last_swap, 1000000100));
  assert(allow(last_hid, 200));
  puts("PASS HID queue depth, oldest event, wrap, bounds and independent rate limits");
}

int main() {
  idroid::kevent::test_timers();
  idroid::ipc::test_ipc();
  test_hid();
  puts("ALL V29 IKERNEL UNIT TESTS PASSED");
}
#endif
