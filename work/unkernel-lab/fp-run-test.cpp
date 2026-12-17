// SPDX-License-Identifier: GPL-3.0-or-later
// Check PC movement, mode gates and page boundaries without a guest image.
#include <cassert>
#include <cstdint>
#include <cstring>

namespace {
namespace vm { constexpr uintptr_t kSharedRegionBase=0x10000, kNestingStart=UINTPTR_MAX; }
struct TestFrame { uint64_t regs[31]{}, pc{}, pstate{}; };
struct VectorContext { alignas(16) __uint128_t vregs[32]{}; uint32_t fpcr{},fpsr{}; } vec;
VectorContext* fp_context(TestFrame&) { return &vec; }
uint32_t count, stop;
extern "C" bool tabphone_fp(uint32_t, void*, void*, void*, uint32_t, void*) {
  return ++count != stop;
}
#define mcontext_t TestFrame
#define TABPHONE_HALF_RUN 1
#include "fp16.inc"
#undef mcontext_t
}
int main() {
  alignas(4096) uint32_t words[2048]{};
  const uint32_t mov = 0x1eee1001, cmp = 0x1ee12000, fmla = 0x0f101043;
  auto run = [&](unsigned offset, unsigned n, bool step=false) {
    TestFrame m;
    m.pc = reinterpret_cast<uintptr_t>(words + offset);
    m.pstate = step ? (1u<<21) : 0;
    count=0;
    bool ok = half_instruction(m, words[offset]);
    assert(ok == (n>0));
    assert(m.pc == reinterpret_cast<uintptr_t>(words + offset + n));
  };
  words[0]=mov; words[1]=cmp; words[2]=0x5400022a; // Conditional branch
  run(0,2);
  run(0,1,true);
  stop=2; run(0,1); stop=1; run(0,0); stop=0;
  for (int i=0;i<2048;i++) words[i]=fmla;
  run(0,4); run(1022,2); run(2047,1);
  words[1]=mov; words[2]=0xf9400020; // Load
  run(0,2);
}
