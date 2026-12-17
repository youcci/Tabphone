// SPDX-License-Identifier: GPL-3.0-or-later
// Private mappings only. Each site has an independent exit to PC + 4.
// The original instruction remains available for modes the helper rejects.
struct alignas(16) HalfFrame {
  __uint128_t v[32];
  uint64_t nzcv;
  uint32_t fpcr, fpsr;
};
static_assert(sizeof(HalfFrame) == 528 && offsetof(HalfFrame, nzcv) == 512);
extern "C" {
  void lab_half_gate();
  extern const uint32_t lab_half_site[12];
  int lab_half_check(HalfFrame*, uint32_t);
  bool tabphone_fp(uint32_t, void*, void*, void*, uint32_t, void*);
}
bool half_site(uint32_t w) {
  return (w & 0xffe01fe0u) == 0x1ee01000u ||   // FMOV H, #imm
         (w & 0xffe0fc00u) == 0x1ee02800u ||   // FADD H
         (w & 0xffe0fc0fu) == 0x1ee02000u ||   // FCMP(E) H, H
         (w & 0xfffffc0fu) == 0x1ee02008u ||   // FCMP(E) H, #0
         (w & 0xbfc0f400u) == 0x0f001000u;     // FMLA H, indexed
}
bool check_half_sites() {
  const uint32_t cases[] = {0x1eee1001, 0x1ee12000, 0x1ee02040, 0x1ee02048,
      0x1ee12010, 0x0f001023, 0x0f101043, 0x0f301043, 0x4f301043, 0x0f001000,
      0x1ee02880, 0x1ee42880};
  uint64_t x[31]{};
  for (auto op : cases) for (unsigned i = 0; i < 8; ++i) {
    if (!half_site(op)) return false;
    HalfFrame a{};
    for (unsigned j = 0; j < 32; ++j) {
      auto u = (i * 32 + j + 1) * 0x9e3779b97f4a7c15ull;
      a.v[j] = (__uint128_t{u} << 64) | uint64_t(u * u);
    }
    a.nzcv = 0x20000000u;
    a.fpcr = (i & 3) << 22;
    a.fpsr = 0x10;
    HalfFrame b = a;
    if (!tabphone_fp(op, x, a.v, &a.nzcv, a.fpcr, &a.fpsr) ||
        !lab_half_check(&b, op) || memcmp(&a, &b, sizeof a)) return false;
  }
  return true;
}
void half_sites(const std::vector<std::pair<uint64_t,uint32_t>>& sites,
                std::vector<std::pair<uint64_t,uint32_t>>& patches) {
  if (sites.empty() || sites.size() > 4096 || g_nro_ranges >= kMaxRoRanges) return;
  static const bool verified = check_half_sites();
  if (!verified) {
    logf("[ARM64] half checks failed, keeping regular handler");
    return;
  }
  auto size = vm::round_up(sites.size() * sizeof lab_half_site);
  auto addr = alloc_trampoline_near(sites.front().first, sites.back().first + 4, size);
  if (!addr || !vm::range_in_guest(addr, size) || !vm::is_free(addr, size)) return;
  auto* base = static_cast<uint32_t*>(mmap(reinterpret_cast<void*>(addr), size, PROT_READ | PROT_WRITE,
                            MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0));
  if (base == MAP_FAILED) return;
  const auto original = patches.size();
  for (size_t i = 0; i < sites.size(); ++i) {
    const auto [pc, op] = sites[i];
    uint32_t* code = base + i * 12;
    const auto entry = reinterpret_cast<uint64_t>(code);
    memcpy(code, lab_half_site, sizeof lab_half_site);
    uint32_t branch;
    if (!encode_b(entry + 24, pc + 4, code + 6) ||
        !encode_b(entry + 36, pc + 4, code + 9) || !encode_b(pc, entry, &branch)) continue;
    code[8] = op;
    auto gate = lab_half_gate;
    memcpy(code + 10, &gate, sizeof gate);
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
  logf("[ARM64] 96 half comparisons passed, %zu half sites translated", patches.size() - original);
}
