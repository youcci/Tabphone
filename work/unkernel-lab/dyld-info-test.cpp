// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic LC_SEGMENT_64 with an unaligned base and two section_64 entries.
#include "dyld-info.h"
#include <cassert>

int main() {
  constexpr uint64_t base = 0x180000000, span = 0x80000;
  uint8_t bytes[1 + 72 + 2 * 80]{};
  auto* seg = bytes + 1;
  auto* section = seg + 72 + 80;
  const auto set = [](uint8_t* p, uint64_t v) { memcpy(p, &v, 8); };
  seg[64] = 2;
  set(seg + 24, base + 0x4000);
  set(seg + 32, 0x4000);
  memcpy(section, "__all_image_info", 16);
  set(section + 32, base + 0x6000);
  set(section + 40, 368);
  auto read = [&](uint32_t len = sizeof(bytes)-1) {
    idroid::DyldInfo d;
    d.note(seg, len, base, span);
    return d;
  };
  const auto d = read();
  assert(d.address == base + 0x6000 && d.size == 368);
  int32_t reply[6] = {0, 0, 0, 0, -1, -1};
  assert(d.reply(reply, 3) == 0 && reply[0] == 0);
  assert(d.reply(reply, 4) == 4 && reply[4] == -1);
  assert(d.reply(reply, 6) == 5 && reply[4] == 1 && reply[5] == -1);
  assert(!memcmp(reply, &d.address, 8) && !memcmp(reply+2, &d.size, 8));
  assert(!read(71).address && !read(sizeof(bytes)-2).address);
  seg[64] = 255;
  assert(!read().address);
  seg[64] = 2;
  section[15] = 'x';
  assert(!read().reply(reply, 5));
  section[15] = 'o';
  set(section + 40, 39);
  assert(!read().address);
  set(section + 40, 368);
  set(section + 32, base + 0x7ff8);
  assert(!read().address);
  set(section + 32, base - 8);
  assert(!read().address);
  set(section + 32, UINT64_MAX - 100);
  set(seg + 24, UINT64_MAX - 200);
  assert(!read().address);
}
