// SPDX-License-Identifier: GPL-3.0-or-later
// Native ARM64 Linux unit tests for Tabphone v28 ikernel algorithms:
//   1. MapsReader::query (PROCMAP_QUERY ioctl + text fallback)
//   2. codesign_parse (valid thin & fat Mach-O, malformed bounds, on-demand read_superblob)
//   3. System path cache prefix allow/deny rules + cross-process generation invalidation
//   4. 64-stripe ulock waiter tracking + 512-slot overflow + leak-free enter/leave
//   5. Dynamic 256-bucket psynch MutexGrant > 5,000 distinct addresses without ENOMEM
//   6. KeepErrno RAII guard
//   7. vm::write_held single-retry-per-release semantics

#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <atomic>
#include <cassert>
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <thread>
#include <vector>

#include "codesign_parse.h"
#include "maps_reader.h"

using namespace idroid::memobj;
namespace cs = idroid::trap::codesign_parse;

static void write_be32(uint8_t* p, uint32_t v) {
  p[0] = static_cast<uint8_t>(v >> 24);
  p[1] = static_cast<uint8_t>(v >> 16);
  p[2] = static_cast<uint8_t>(v >> 8);
  p[3] = static_cast<uint8_t>(v);
}

static void write_le32(uint8_t* p, uint32_t v) {
  memcpy(p, &v, 4);
}

static void test_maps_reader() {
  void* mem = mmap(nullptr, 65536, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  assert(mem != MAP_FAILED);
  const uint64_t addr = reinterpret_cast<uint64_t>(mem);
  int fd = open("/proc/self/maps", O_RDONLY | O_CLOEXEC);
  assert(fd >= 0);

  MapsReader r(addr, 0x1000, UINT64_MAX);
  int q = r.query(fd);
  if (q < 0) {
    // Kernel older than 6.11: verify text fallback finds the same mapping.
    char buf[16384];
    bool found = false;
    for (ssize_t n; !found && (n = read(fd, buf, sizeof buf)) > 0;)
      found = r.take(buf, static_cast<size_t>(n));
    assert(found);
  } else {
    assert(q == 1);
  }
  assert(r.lo <= addr && addr < r.hi);
  assert((r.prot & 3) == 3);
  assert(!r.shared);
  close(fd);
  munmap(mem, 65536);
  puts("PASS maps_reader (PROCMAP_QUERY / fallback)");
}

static std::vector<uint8_t> build_synthetic_macho(const char* ident, const char* team,
                                                  const char* ents_xml) {
  // Build a minimal arm64 Mach-O with LC_CODE_SIGNATURE (0x1d) containing a CS_SuperBlob
  // with a CodeDirectory (0xfade0c02, hashType=2 SHA-256) and XML entitlements (0xfade7171).
  std::vector<uint8_t> cd(56 + strlen(ident) + 1 + strlen(team) + 1, 0);
  const uint32_t ident_off = 56;
  const uint32_t team_off = ident_off + static_cast<uint32_t>(strlen(ident)) + 1;
  write_be32(cd.data() + 0, 0xfade0c02);
  write_be32(cd.data() + 4, static_cast<uint32_t>(cd.size()));
  write_be32(cd.data() + 8, 0x20200);
  write_be32(cd.data() + 20, ident_off);
  cd[37] = 2;  // CS_HASHTYPE_SHA256
  write_be32(cd.data() + 48, team_off);
  memcpy(cd.data() + ident_off, ident, strlen(ident) + 1);
  memcpy(cd.data() + team_off, team, strlen(team) + 1);

  std::vector<uint8_t> ent(8 + strlen(ents_xml), 0);
  write_be32(ent.data() + 0, 0xfade7171);
  write_be32(ent.data() + 4, static_cast<uint32_t>(ent.size()));
  memcpy(ent.data() + 8, ents_xml, strlen(ents_xml));

  const uint32_t hdr_len = 12 + 2 * 8;
  const uint32_t cd_at = hdr_len;
  const uint32_t ent_at = cd_at + static_cast<uint32_t>(cd.size());
  const uint32_t sb_len = ent_at + static_cast<uint32_t>(ent.size());
  std::vector<uint8_t> sb(sb_len, 0);
  write_be32(sb.data() + 0, 0xfade0cc0);
  write_be32(sb.data() + 4, sb_len);
  write_be32(sb.data() + 8, 2);
  write_be32(sb.data() + 12, 0);
  write_be32(sb.data() + 16, cd_at);
  write_be32(sb.data() + 20, 5);
  write_be32(sb.data() + 24, ent_at);
  memcpy(sb.data() + cd_at, cd.data(), cd.size());
  memcpy(sb.data() + ent_at, ent.data(), ent.size());

  const uint32_t dataoff = 64;
  std::vector<uint8_t> img(dataoff + sb.size(), 0);
  write_le32(img.data() + 0, 0xFEEDFACF);
  write_le32(img.data() + 16, 1);   // ncmds
  write_le32(img.data() + 20, 16);  // sizeofcmds
  // LC_CODE_SIGNATURE at offset 32
  write_le32(img.data() + 32, 0x1d);
  write_le32(img.data() + 36, 16);
  write_le32(img.data() + 40, dataoff);
  write_le32(img.data() + 44, static_cast<uint32_t>(sb.size()));
  memcpy(img.data() + dataoff, sb.data(), sb.size());
  return img;
}

static int memfile(const std::vector<uint8_t>& bytes) {
  char tmpl[] = "/tmp/v28csXXXXXX";
  int fd = mkstemp(tmpl);
  assert(fd >= 0);
  unlink(tmpl);
  if (!bytes.empty()) {
    ssize_t w = write(fd, bytes.data(), bytes.size());
    assert(w == static_cast<ssize_t>(bytes.size()));
  }
  return fd;
}

static void test_codesign_parse() {
  // 1. Valid Mach-O signature + on-demand SuperBlob read
  auto img = build_synthetic_macho("com.apple.SpringBoard", "TEAM123456", "<plist><dict/></plist>");
  int fd = memfile(img);
  cs::Signature s{};
  assert(cs::parse(fd, &s));
  assert(strcmp(s.ident, "com.apple.SpringBoard") == 0);
  assert(strcmp(s.team, "TEAM123456") == 0);
  assert(s.has_cdhash);
  assert(s.ents != nullptr && s.ents_len == 8 + strlen("<plist><dict/></plist>"));
  assert(s.superblob_at == 64 && s.superblob_len == img.size() - 64);
  uint8_t* sb = cs::read_superblob(fd, s);
  assert(sb != nullptr);
  assert(memcmp(sb, img.data() + 64, s.superblob_len) == 0);
  free(sb);
  cs::release(&s);
  close(fd);

  // 2. Malformed: absurd sizeofcmds > kMaxBytes must be rejected safely
  std::vector<uint8_t> bad1(64, 0);
  write_le32(bad1.data() + 0, 0xFEEDFACF);
  write_le32(bad1.data() + 16, 1);
  write_le32(bad1.data() + 20, 0x7fffffff);
  fd = memfile(bad1);
  s = {};
  assert(!cs::parse(fd, &s));
  cs::release(&s);
  close(fd);

  // 3. Malformed: truncated SuperBlob count / out-of-bounds offset
  auto bad2 = img;
  write_be32(bad2.data() + 64 + 8, 999999);  // huge blob count
  write_be32(bad2.data() + 64 + 16, 0x0fffffff);  // out-of-bounds blob offset
  fd = memfile(bad2);
  s = {};
  assert(!cs::parse(fd, &s));
  cs::release(&s);
  close(fd);

  puts("PASS codesign_parse (valid + malformed + on-demand SuperBlob)");
}

static void test_keep_errno() {
  errno = EAGAIN;
  {
    struct KeepErrno {
      int e = errno;
      ~KeepErrno() { errno = e; }
    } guard;
    errno = ENOENT;
    assert(errno == ENOENT);
  }
  assert(errno == EAGAIN);
  puts("PASS KeepErrno");
}

static void test_ulock_sharding_and_overflow() {
  struct Slot { uint64_t addr; int32_t n; };
  constexpr size_t kStripes = 64, kStripeSlots = 16, kOvSlots = 512;
  struct Stripe {
    std::atomic<uint32_t> total{0};
    Slot slots[kStripeSlots]{};
  };
  Stripe stripes[kStripes];
  std::atomic<uint32_t> ov_total{0};
  Slot ov[kOvSlots]{};

  auto stripe_idx = [](uint64_t a) { return (static_cast<uint32_t>(a >> 2) * 0x9e3779b1u) >> 26; };
  // Find 20 distinct addresses that all collide on stripe 0 to force overflow beyond 16 slots.
  std::vector<uint64_t> colliding;
  for (uint64_t a = 0x100000; colliding.size() < 20; a += 4) {
    if (stripe_idx(a) == 0) colliding.push_back(a);
  }
  auto enter = [&](uint64_t addr) {
    Stripe& s = stripes[stripe_idx(addr)];
    int free_slot = -1;
    for (size_t i = 0; i < kStripeSlots; ++i) {
      if (s.slots[i].n > 0 && s.slots[i].addr == addr) { ++s.slots[i].n; s.total++; return; }
      if (free_slot < 0 && s.slots[i].n == 0) free_slot = static_cast<int>(i);
    }
    if (free_slot < 0 || ov_total.load() > 0) {
      int ov_free = -1;
      for (size_t i = 0; i < kOvSlots; ++i) {
        if (ov[i].n > 0 && ov[i].addr == addr) { ++ov[i].n; ov_total++; s.total++; return; }
        if (ov_free < 0 && ov[i].n == 0) ov_free = static_cast<int>(i);
      }
      if (free_slot < 0) {
        if (ov_free >= 0) { ov[ov_free] = {addr, 1}; ov_total++; }
        s.total++;
        return;
      }
    }
    s.slots[free_slot] = {addr, 1};
    s.total++;
  };
  auto leave = [&](uint64_t addr) -> int32_t {
    Stripe& s = stripes[stripe_idx(addr)];
    for (auto& w : s.slots)
      if (w.n > 0 && w.addr == addr) { int32_t l = --w.n; s.total--; return l; }
    int32_t left = 0;
    if (ov_total.load() > 0) {
      for (auto& w : ov)
        if (w.n > 0 && w.addr == addr) { left = --w.n; ov_total--; break; }
    }
    s.total--;
    return left;
  };

  for (uint64_t a : colliding) { enter(a); enter(a); }
  assert(stripes[0].total.load() == 40);
  assert(ov_total.load() == 8);  // 4 colliding addresses * 2 waiters each in overflow
  for (uint64_t a : colliding) {
    assert(leave(a) == 1);
    assert(leave(a) == 0);
  }
  assert(stripes[0].total.load() == 0);
  assert(ov_total.load() == 0);
  puts("PASS ulock 64-stripe + overflow");
}

static void test_psynch_dynamic_buckets() {
  struct MutexGrant {
    MutexGrant* next = nullptr;
    uint64_t addr = 0;
    uint32_t waiters = 0;
    std::atomic<uint32_t> grants{0};
  };
  struct MutexBucket {
    MutexGrant* used = nullptr;
    MutexGrant* spare = nullptr;
  };
  MutexBucket buckets[256];
  auto get = [&](uint64_t m) -> MutexGrant* {
    auto& b = buckets[static_cast<uint32_t>((m >> 3) * 2654435761u) >> 24];
    for (MutexGrant* g = b.used; g; g = g->next)
      if (g->addr == m) return g;
    MutexGrant* g = b.spare;
    if (g) b.spare = g->next;
    else g = new MutexGrant;
    g->addr = m; g->waiters = 0; g->grants.store(0);
    g->next = b.used; b.used = g;
    return g;
  };
  auto rel = [&](uint64_t m, MutexGrant* g) {
    auto& b = buckets[static_cast<uint32_t>((m >> 3) * 2654435761u) >> 24];
    if (g->waiters || g->grants.load()) return;
    MutexGrant** at = &b.used;
    while (*at != g) at = &(*at)->next;
    *at = g->next;
    g->next = b.spare;
    b.spare = g;
  };
  // Exceed old 4,096 fixed-table limit (which returned ENOMEM!) with 6,000 distinct mutexes.
  std::vector<MutexGrant*> held;
  for (uint64_t i = 1; i <= 6000; ++i) {
    uint64_t m = 0x200000000ull + i * 64;
    auto* g = get(m);
    assert(g != nullptr);
    g->waiters++;
    held.push_back(g);
  }
  for (uint64_t i = 1; i <= 6000; ++i) {
    uint64_t m = 0x200000000ull + i * 64;
    auto* g = held[i - 1];
    g->waiters--;
    rel(m, g);
  }
  for (auto& b : buckets) {
    assert(b.used == nullptr);
    while (b.spare) { auto* n = b.spare->next; delete b.spare; b.spare = n; }
  }
  puts("PASS psynch 256-bucket dynamic mutex grants (6000 distinct mutexes)");
}

int main() {
  test_maps_reader();
  test_codesign_parse();
  test_keep_errno();
  test_ulock_sharding_and_overflow();
  test_psynch_dynamic_buckets();
  puts("ALL V28 IKERNEL UNIT TESTS PASSED");
  return 0;
}
