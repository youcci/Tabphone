#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""On an arm64 Mac compare the AArch64 context bridge with physical FP16."""
from pathlib import Path
import platform
import subprocess
import tempfile
import re
if platform.system() != "Darwin" or platform.machine() != "arm64":
    raise SystemExit("Native half comparison needs an arm64 Mac")
ops = [0x1eee1001, 0x1ee12000, 0x1ee02040, 0x1ee02048, 0x1ee12010, 0x0f001023,
       0x0f101043, 0x0f301043, 0x4f301043, 0x0f001000, 0x1ee02880, 0x1ee42880]
subprocess.run(["cargo", "+nightly-2026-10-25", "build", "--release", "--locked",
                "--manifest-path", "fp/Cargo.toml"], check=True)
with tempfile.TemporaryDirectory() as test:
    tmp = Path(test)
    # Only symbol decoration and object directives differ on Darwin.
    source = Path("half.S").read_text()
    source = re.sub(r"^\.(?:hidden|type|size|section).*?$", "", source, flags=re.M)
    source = source.replace("lab_half_", "_lab_half_").replace("tabphone_half", "_tabphone_half")
    native = source[source.index(".globl _lab_half_check"):]
    native = native.replace("_lab_half_check", "_lab_native_check")
    native = native.replace("    bl _lab_half_gate", """
    adr x17, Lcases
    add x17,x17,x16,lsl #3
    br x17
Lcases:
""" + "".join(f"    .long {word:#x}\n    b Lend\n" for word in ops) + """
Lend:
    mov w16,#1""")
    asm = tmp / 'half.S'
    asm.write_text(source + '\n' + native)
    cpp = tmp / 'check.cpp'
    header = Path("half.inc").read_text().split('void half_sites(')[0]
    cpp.write_text('#include <cstddef>\n#include <cstdint>\n#include <cstring>\n' +
                   '#include <cassert>\n#include <cstdio>\n' + header +
                   '\nconstexpr uint32_t ops[] = {' + ','.join(map(hex,ops)) + '};\n' + r"""
extern "C" int lab_native_check(HalfFrame*, uint32_t);
int main() {
  assert(check_half_sites());
  HalfFrame invalid{}, HalfFrameZero{};
  assert(!lab_half_check(&invalid, 0));
  assert(!memcmp(&invalid, &HalfFrameZero, sizeof invalid));
  unsigned n = 0;
  for (uint32_t j = 0; j < sizeof(ops)/4; ++j) {
    for (unsigned i = 0; i < 65536; ++i) {
      HalfFrame actual{};
      for(unsigned k=0;k<32;++k) {
        uint64_t x = 0x9e3779b97f4a7c15ull * (i+37*k+1);
        actual.v[k] = (__uint128_t(x*x)<<64) | (x & ~65535ull) | uint16_t(i+47*k);
      }
      actual.nzcv = uint64_t(i%16)<<28;
      actual.fpcr = ((i&3)<<22) | ((i&8)<<22);
      actual.fpsr = (i&16);
      HalfFrame expected = actual;
      assert(lab_native_check(&expected, j));
      assert(lab_half_check(&actual, ops[j]));
      if (memcmp(&expected,&actual,sizeof actual)) {
        fprintf(stderr,"mismatch at %x input %u, flags %x vs %x\n",
                ops[j],i,actual.fpsr,expected.fpsr);
        return 1;
      }
      ++n;
    }
  }
  printf("%u full FP frames match arm64 hardware\n",n);
}
""")
    binary = tmp / 'check'
    subprocess.run(["clang++", "-std=c++20", "-O2", asm, cpp, "fp/target/release/libtabphone_fp.a",
                    "-o", binary],check=True)
    subprocess.run([binary],check=True)
