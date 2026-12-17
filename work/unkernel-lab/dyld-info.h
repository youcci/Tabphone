// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <cstdint>
#include <cstring>

namespace idroid {

// Guest addresses only. The loader populates this live object as images load.
// Layouts: SDK mach-o/loader.h, mach-o/dyld_images.h and mach/task_info.h.
struct DyldInfo {
  uint64_t address = 0, size = 0;

  // Carryseed maps the shared cache at its linked guest addresses.
  void note(const uint8_t* segment, uint32_t length, uint64_t base, uint64_t span) {
    constexpr uint32_t header = 72, stride = 80;
    if (length < header || address) return;
    uint32_t count;
    uint64_t start, bytes;
    memcpy(&count, segment + 64, 4);
    if (count > (length - header) / stride) return;
    memcpy(&start, segment + 24, 8);
    memcpy(&bytes, segment + 32, 8);
    if (span > UINT64_MAX - base || start < base || bytes > span || start - base > span - bytes)
      return;
    for (uint32_t i = 0; i < count; ++i) {
      const auto* section = segment + header + stride * i;
      if (memcmp(section, "__all_image_info", 16)) continue;
      uint64_t addr, len;
      memcpy(&addr, section + 32, 8);
      memcpy(&len, section + 40, 8);
      // Include at least the 64-bit dyldImageLoadAddress field at offset 32.
      if (addr < start || len < 40 || len > bytes || addr - start > bytes - len) return;
      address = addr;
      size = len;
      return;
    }
  }

  uint32_t reply(int32_t* words, uint32_t capacity) const {
    if (!address || capacity < 4) return 0;
    memcpy(words, &address, 8);
    memcpy(words + 2, &size, 8);
    if (capacity == 4) return 4;  // older clients omit the format
    words[4] = 1;  // TASK_DYLD_ALL_IMAGE_INFO_64
    return 5;
  }
};

}  // namespace idroid
