// SPDX-License-Identifier: GPL-3.0-or-later
// Host-only test of the loader's selection rules. No guest files are used.
#include <cassert>
#include <cstdint>
#include <cstring>
#include <utility>
#include <vector>
#include "plain_forms.h"
namespace vm { constexpr uint64_t kPage = 16384; }
struct CacheMapping { uint64_t addr, size, file_off; uint32_t max_prot, init_prot; };
using idroid::plain_forms::plain_form;
namespace plain_forms = idroid::plain_forms;
constexpr unsigned AT_HWCAP = 16, HWCAP_PACA = 1u << 30;
static unsigned caps;
static unsigned getauxval(unsigned key) { assert(key == AT_HWCAP); return caps; }
static const char* g_exe_path = "/sbin/launchd";
#include "cache-fast.inc"
static std::vector<std::pair<uint64_t, uint32_t>> sites;
void patch_pages_words(std::vector<std::pair<uint64_t, uint32_t>>& pending) {
  sites.insert(sites.end(), pending.begin(), pending.end());
}
int main() {
  alignas(vm::kPage) uint32_t page[vm::kPage/4]{};
  const auto addr = reinterpret_cast<uint64_t>(page);
  CacheMapping m{addr, sizeof page, 0, 5, 5};
  page[0] = 0xd71f0a11u;
  page[2] = 0xf9400230u;
  page[3] = 0xd71f0a11u;
  page[10] = 0xf9400230u;
  page[11] = 0xd71f0a12u;
  prepare_stub_mapping(m);
  assert(sites.size() == 1 && sites[0].first == addr + 12 && sites[0].second == 0xd61f0200u);
  sites.clear();
  caps = HWCAP_PACA; prepare_stub_mapping(m); caps = 0;
  g_exe_path = "/bin/df"; prepare_stub_mapping(m); g_exe_path = "/sbin/launchd";
  m.max_prot = 7; prepare_stub_mapping(m); m.max_prot = 5;
  m.init_prot = 1; prepare_stub_mapping(m); m.init_prot = 5;
  --m.size; prepare_stub_mapping(m); ++m.size;
  page[1024] = 0xfeedfacfu; page[1025] = 0x0100000cu;
  prepare_stub_mapping(m);
  assert(sites.empty());
  assert(frequent_library("/usr/lib/libobjc.A.dylib"));
  assert(!frequent_library("/usr/lib/system/libcorecrypto.dylib"));
  for (uint32_t size = 0; size < 4; ++size)
    for (uint32_t regs = 0; regs <= 1023; ++regs) {
      const auto fields = (size << 30) | regs;
      const auto load = 0x38bfc000u | fields;
      assert(plain_form(load, {false, true}) == (0x08dffc00u | fields));
      assert(!plain_form(load, {true, false}));
    }
}
