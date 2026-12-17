// SPDX-License-Identifier: GPL-3.0-or-later
// Carryseed's fwprep normally does this work when preparing the disk on
// the target CPU. Here the preparation host and the browser CPU differ.
// Use Carryseed's own translations only in the private launchd mappings.
// A standalone guest cannot amortize a whole cache walk across its children.
void patch_pages_words(std::vector<std::pair<uint64_t, uint32_t>>& patches);
bool shared_boot() { return !strcmp(g_exe_path, "/sbin/launchd"); }

void prepare_stub_mapping(const CacheMapping& m) {
  // As in tools/fwprep/cache.go rewriteStubs, only a headerless executable
  // mapping can contain the shared stubs. Skip large or unaligned mappings.
  if (!shared_boot() || m.init_prot != 5 || (m.max_prot & 2) ||
      m.size > 2 * 1024 * 1024 || ((m.addr | m.size) & (vm::kPage - 1)) ||
      (getauxval(AT_HWCAP) & HWCAP_PACA)) return;
  const auto* p = reinterpret_cast<const uint32_t*>(m.addr);
  const size_t words = m.size / 4;
  for (size_t i = 0; i + 8 <= words; i += 4096 / 4)
    if (p[i] == 0xfeedfacfu && p[i+1] == 0x0100000cu) return;
  std::vector<std::pair<uint64_t, uint32_t>> sites;
  for (size_t i = 1; i < words; ++i) {
    if (p[i-1] != 0xf9400230u || p[i] != 0xd71f0a11u) continue;
    if (const auto w = plain_forms::plain_form(p[i], {true, false}))
      sites.emplace_back(m.addr + i * 4, w);
  }
  patch_pages_words(sites);
}

// The most frequently used libraries share an instruction-section walk
// with fast_svc. Do not scan unrelated images or self-checking libraries.
bool frequent_library(const char* name) {
  constexpr const char* names[] = {
    "/usr/lib/libobjc.A.dylib", "/usr/lib/swift/libswiftCore.dylib",
    "/usr/lib/system/libsystem_platform.dylib", "/usr/lib/system/libxpc.dylib",
    "/usr/lib/system/libsystem_c.dylib", "/usr/lib/system/libsystem_trace.dylib",
    "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
    "/System/Library/Frameworks/Foundation.framework/Foundation",
    "/System/Library/Frameworks/QuartzCore.framework/QuartzCore",
#ifdef TABPHONE_UI_PREP
    "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics",
    "/System/Library/PrivateFrameworks/UIKitCore.framework/UIKitCore",
    "/System/Library/PrivateFrameworks/IconServices.framework/IconServices",
    "/System/Library/PrivateFrameworks/RenderBox.framework/RenderBox",
    "/System/Library/PrivateFrameworks/SpringBoard.framework/SpringBoard",
    "/System/Library/PrivateFrameworks/SpringBoardHome.framework/SpringBoardHome",
    "/System/Library/PrivateFrameworks/FrontBoardServices.framework/FrontBoardServices",
#endif
  };
  for (const char* path : names) if (!strcmp(path, name)) return true;
  return false;
}
