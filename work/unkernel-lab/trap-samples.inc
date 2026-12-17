// SPDX-License-Identifier: GPL-3.0-or-later
// Diagnostic builds only. Approximate instruction emulation frequency per
// Linux guest process. One line for each 8192 entries to the same path.
// In a signal handler use only lock-free increments and a bounded write.
namespace {
enum class TrapSample : unsigned {
  counter, rewrite, jscvt, sha3, generic, rcpc, address, half, raced, count
};
static_assert(__atomic_always_lock_free(sizeof(uint32_t), nullptr));
uint32_t trap_samples[static_cast<unsigned>(TrapSample::count)]{};
void sample_path(TrapSample type, uint64_t pc) {
  const unsigned index = static_cast<unsigned>(type);
  const auto count = __atomic_add_fetch(&trap_samples[index], 1, __ATOMIC_RELAXED);
  if (count & 8191u) return;
  const int saved = errno;
  char line[] = "[ISA] - pid=00000000 count=00000000 pc=0000000000000000\n";
  line[6] = "TWJSGRAHX"[index];
  auto hex = [](char* out, unsigned width, uint64_t value) {
    while (width) {
      out[--width] = "0123456789abcdef"[value & 15u];
      value >>= 4;
    }
  };
  hex(line + 12, 8, getpid());
  hex(line + 27, 8, count);
  hex(line + 39, 16, pc);
  const auto result = write(kLogFd, line, sizeof line - 1);
  (void)result;
  errno = saved;
}
}  // namespace
