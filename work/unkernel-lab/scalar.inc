// SPDX-License-Identifier: GPL-3.0-or-later
// Used only for the software PACGA model when HWCAP_PACG is absent.
// No key is placed in the generated code. Destinations other than x8,
// unrelated registers and all other images retain the regular handler.
extern "C" {
  uint64_t lab_keyed_scalar(uint64_t, uint64_t);
  void lab_x8_x10();
  void lab_x0_x8();
  void lab_x21_x8();
  extern const uint32_t lab_scalar_site[8];
  uint64_t lab_check_scalar(void (*)(), uint64_t, uint64_t, uint64_t, uint64_t);
}
using ScalarGate = void (*)();
ScalarGate scalar_gate(uint32_t insn) {
  switch (insn) {
    case 0x9aca3108: return lab_x8_x10;
    case 0x9ac83008: return lab_x0_x8;
    case 0x9ac832a8: return lab_x21_x8;
    default: return nullptr;
  }
}
bool scalar_check() {
  for (uint64_t i = 0; i < 32; ++i) {
    const auto x8 = i * 0x9e3779b97f4a7c15ull;
    const auto x10 = ~x8, x0 = x8 ^ 0xaaaaaaaa55555555ull, x21 = x8 * x8 + 1;
    for (auto gate : {lab_x8_x10, lab_x0_x8, lab_x21_x8}) {
      auto a = gate == lab_x8_x10 ? x8 : gate == lab_x0_x8 ? x0 : x21;
      auto b = gate == lab_x8_x10 ? x10 : x8;
      if (lab_check_scalar(gate, x8, x10, x0, x21) != lab_keyed_scalar(a, b)) return false;
    }
  }
  return true;
}
void scalar_sites(const std::vector<std::pair<uint64_t, ScalarGate>>& sites,
                  std::vector<std::pair<uint64_t, uint32_t>>& patches) {
  if (sites.empty() || sites.size() > 256 || g_nro_ranges >= kMaxRoRanges) return;
  if (!scalar_check()) fatal("ARM64 scalar check failed");
  const auto size = vm::round_up(sites.size() * sizeof lab_scalar_site);
  const auto addr = alloc_trampoline_near(sites.front().first, sites.back().first + 4, size);
  // The unoccupied part of Carryseed's guest address space is already
  // reserved as PROT_NONE by vm::init. Follow the loader's allocation
  // protocol only for a verified free guest range.
  if (!addr || !vm::range_in_guest(addr, size) || !vm::is_free(addr, size)) return;
  auto* base = static_cast<uint32_t*>(mmap(reinterpret_cast<void*>(addr), size, PROT_READ | PROT_WRITE,
                            MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0));
  if (base == MAP_FAILED) return;
  if (reinterpret_cast<uint64_t>(base) != addr) { munmap(base, size); return; }
  const auto original = patches.size();
  for (size_t i = 0; i < sites.size(); ++i) {
    const auto [pc, gate] = sites[i];
    uint32_t* code = base + i * 8;
    const auto entry = reinterpret_cast<uint64_t>(code);
    memcpy(code, lab_scalar_site, sizeof lab_scalar_site);
    uint32_t branch;
    if (!encode_b(entry + 16, pc + 4, code + 4) || !encode_b(pc, entry, &branch)) continue;
    memcpy(code + 6, &gate, sizeof gate);
    patches.emplace_back(pc, branch);
  }
  __builtin___clear_cache(reinterpret_cast<char*>(base), reinterpret_cast<char*>(base) + size);
  if (patches.size() == original || mprotect(base, size, PROT_READ | PROT_EXEC)) {
    patches.resize(original);
    if (mmap(base, size, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0) == MAP_FAILED)
      fatal("Could not restore a guest reservation");
    return;
  }
  vm::mark(addr, size, true);
  g_ro_ranges[g_nro_ranges++] = {addr, addr + size};
  logf("[ARM64] 96 scalar comparisons passed, %zu keyed sites translated", patches.size() - original);
}
