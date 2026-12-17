// SPDX-License-Identifier: GPL-3.0-or-later
// Linux AArch64 supplies 31 64-bit registers and 32 aligned 128-bit vectors.
// Only enter the reference decoder for an otherwise unhandled FP trap.
extern "C" bool tabphone_fp(uint32_t, void*, void*, void*, uint32_t, void*);
bool half_instruction(mcontext_t& m, uint32_t word) {
  auto* fp = fp_context(m);
  if (!fp || (reinterpret_cast<uintptr_t>(fp->vregs) & 15)) return false;
  static_assert(sizeof(m.regs) == 31 * 8 && sizeof(fp->vregs) == 32 * 16);
  if (!tabphone_fp(word, m.regs, fp->vregs, &m.pstate, fp->fpcr, &fp->fpsr)) return false;
  m.pc += 4;
#if defined(TABPHONE_HALF_RUN)
  // Common graphics sequences use an immediate followed by a comparison,
  // or several indexed fused operations. Remain in the current readable
  // 4 KiB page and stop at any other instruction or a single-step request.
  // Vetro still decodes and executes every operation, in guest order.
  if ((m.pstate & (1u << 21)) || m.pc < vm::kSharedRegionBase || m.pc >= vm::kNestingStart)
    return true;
  for (int i = 1; i < 4 && (m.pc & 4095); ++i) {
    uint32_t next;
    memcpy(&next, reinterpret_cast<const void*>(m.pc), sizeof next);
    if ((next & 0xffe0fc07u) != 0x1ee02000u &&   // FCMP(E) H
        (next & 0xffe01fe0u) != 0x1ee01000u &&   // FMOV H, #imm
        (next & 0xbfc0f400u) != 0x0f001000u)     // FMLA H, indexed
      break;
    if (!tabphone_fp(next, m.regs, fp->vregs, &m.pstate, fp->fpcr, &fp->fpsr)) break;
    m.pc += 4;
  }
#endif
  return true;
}
