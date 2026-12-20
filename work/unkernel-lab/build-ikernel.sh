#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
cd "$(dirname "$0")"
NDK="${ANDROID_NDK:-$HOME/Library/Android/sdk/ndk/27.1.12297006}"
case "${LAB_GUEST_VERSION:-workspace}" in
  workspace) suffix=; source_dir=../carryseed ;;
  0.3.1)
    suffix=-0.3.1
    source_dir=tmp/carryseed-new
    rev=bd87e21b3bb9a41fcab53dddb2c9ccc596fe2065
    if [[ ! -d "$source_dir" ]]; then
      git init -q "$source_dir"
      git -C "$source_dir" fetch --depth 1 https://github.com/everettjf/carryseed.git "$rev"
      git -C "$source_dir" checkout --detach FETCH_HEAD
    fi
    test "$(git -C "$source_dir" rev-parse HEAD)" = "$rev"
    git -C "$source_dir" diff --quiet HEAD -- CMakeLists.txt kernel
    ;;
  *) echo "Unsupported LAB_GUEST_VERSION" >&2; exit 1 ;;
esac
if [[ "${LAB_FAST:-0}" == 1 ]]; then
  test "$suffix" = -0.3.1
  suffix="$suffix-fast"
fi
if [[ "${LAB_LATENCY:-0}" == 1 ]]; then
  test "$suffix" = -0.3.1-fast
  suffix="$suffix-latency"
fi
if [[ "${LAB_FOREGROUND:-0}" == 1 ]]; then
  test "$suffix" = -0.3.1-fast
  suffix="$suffix-foreground"
fi
if [[ "${LAB_SCALAR:-0}" == 1 ]]; then
  test "${LAB_FAST:-0}" = 1
  suffix="$suffix-scalar"
fi
if [[ "${LAB_UI_PREP:-0}" == 1 ]]; then
  test "${LAB_SCALAR:-0}" = 1
  suffix="$suffix-ui"
fi
if [[ "${LAB_HALF:-0}" == 1 ]]; then
  test "${LAB_FAST:-0}" = 1
  suffix="$suffix-half"
fi
if [[ "${LAB_MACH:-0}" == 1 ]]; then
  test "${LAB_FAST:-0}" = 1
  suffix="$suffix-mach"
fi
if [[ "${LAB_RB_ICONS:-0}" == 1 ]]; then
  test "$suffix" = -0.3.1-fast-foreground-scalar
  suffix="$suffix-icons"
fi
if [[ "${LAB_FORK_SAFE:-0}" == 1 ]]; then
  test "${LAB_FAST:-0}" = 1
  suffix="$suffix-forksafe"
fi
if [[ "${LAB_PROFILE:-0}" == 1 ]]; then suffix="$suffix-trace"; fi
case "${LAB_BOOT_WAITS:-0}" in
  0) ;;
  1|steps)
    test "$suffix" = -0.3.1-fast-foreground-scalar -o "$suffix" = -0.3.1-fast-foreground-scalar-forksafe
    if [[ "$LAB_BOOT_WAITS" == steps ]]; then suffix="$suffix-steps"; else suffix="$suffix-waits"; fi ;;
  *) echo "Invalid LAB_BOOT_WAITS" >&2; exit 1 ;;
esac
cargo +nightly-2026-10-25 build --manifest-path fp/Cargo.toml --release --target aarch64-linux-android -Zbuild-std=std,panic_abort
src="tmp/src$suffix"
build="tmp/build$suffix"
mkdir -p "$src"
cp -Rp "$source_dir/CMakeLists.txt" "$source_dir/kernel" "$src/"
echo 'target_link_libraries(ikernel PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../../fp/target/aarch64-linux-android/release/libtabphone_fp.a" dl)' >> "$src/CMakeLists.txt"
cp fp16.inc "$src/kernel/"
python3 - "$src" <<'PY'
from pathlib import Path
import sys
kernel=Path(sys.argv[1])/'kernel'
if kernel.parent.name.endswith('-trace'):
    # Log the sending process inside the disposable VM. Leave signal
    # delivery and the terminate-with-payload implementation intact.
    p=kernel/'bsd.cpp'
    s=p.read_text()
    marker='ILOG(kMissing, "terminate_with_payload:'
    assert s.count(marker)==1
    p.write_text(s.replace(marker,'logf("[exit] terminate_with_payload:'))
    p=kernel/'proc.cpp'
    s=p.read_text()
    marker='if (::kill(hpid, sig) != 0)'
    assert s.count(marker)==1
    p.write_text(s.replace(marker,'''if (sig == SIGKILL)
    logf("[exit] sender=%d (%s) target=%d host=%d", self().pid, self().path, gpid, hpid);
  '''+marker))
# The pinned kwemu exposes a 1 GHz instruction count local to each CPU.
# Use the common kernel time source for Mach time. The 62.5 MHz Vetro
# counter remains valid and continues to use the original implementation.
p=kernel/'commpage.cpp'
s=p.read_text()
entry='uint64_t cntvct() {'
assert s.count(entry)==1
p.write_text(s.replace(entry,entry+'''
  if (cntfrq() == 1000000000ULL) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts)) fatal("missing monotonic time");
    return static_cast<uint64_t>(ts.tv_sec) * 1000000000ULL + ts.tv_nsec;
  }'''))
p=kernel/'isa_compat.cpp'
s=p.read_text()
where='// FJCVTZS truncates'
early='  if (!g_jscvt && !g_address_pac && !g_generic_pac && !g_rcpc && !g_sha3) return false;\n'
call='  return rewritten_meanwhile(m.pc);'
assert s.count(where)==1 and s.count(early)==1 and s.count(call)==1
s=s.replace(where,'#include "fp16.inc"\n\n'+where).replace(early,'').replace(call,'''  if (half_instruction(m, insn)) return true;
  if (rewritten_meanwhile(m.pc)) return true;
  logf("ikernel: unsupported instruction %08x", insn);
  return false;''')
if kernel.parent.name.endswith('-trace'):
    def once(old,new):
        global s
        assert s.count(old)==1,old
        s=s.replace(old,new)
    m='void reset_after_fork() {'
    once(m,Path('trap-samples.inc').read_text()+'\n'+m+' memset(trap_samples, 0, sizeof trap_samples);')
    m='  // Before the feature flags:'
    once(m,'  const auto site = m.pc;\n'+m)
    for kind,marker in [('counter','    const unsigned rt = insn & 31;'),
                        ('generic','    const unsigned rd = insn & 31;\n    const unsigned rn = (insn >> 5) & 31;\n    const unsigned rm')]:
        marker_pos=s.index(marker,s.index('bool emulate(ucontext_t* uc)'))
        s=s[:marker_pos]+'    sample_path(TrapSample::'+kind+', site);\n'+s[marker_pos:]
    for kind,expr in [('rewrite','rewrite_page(m.pc)'),('address','address_pac(m, insn)'),
                      ('half','half_instruction(m, insn)'),('raced','rewritten_meanwhile(m.pc)')]:
        once(expr+') return true;',expr+') { sample_path(TrapSample::'+kind+', site); return true; }')
    for kind,fn in [('jscvt','jscvt'),('sha3','sha3'),('rcpc','ldapr')]:
        once('return '+fn+'(m, insn);','return sample_path(TrapSample::'+kind+', site), '+fn+'(m, insn);')
p.write_text(s)
PY
if [[ "${LAB_FAST:-0}" == 1 ]]; then python3 fast-build.py "$src"; fi
if [[ "${LAB_FORK_SAFE:-0}" == 1 ]]; then python3 fork-safe.py "$src"; fi
if [[ "${LAB_BOOT_WAITS:-0}" != 0 ]]; then python3 boot-waits.py "$src"; fi
cmake -S "$src" -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release \
 -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
 -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-33
cmake --build "$build" --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-8}"
if [[ "${LAB_SCALAR:-0}" == 1 ]]; then
  "$NDK/toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-objdump" --no-show-raw-insn --no-leading-addr --disassemble-symbols=lab_keyed_scalar "$build/ikernel" | python3 -c '
import re,sys
s=sys.stdin.read()
assert "<lab_keyed_scalar>:" in s and re.search(r"\bret\b",s), "Missing scalar operation"
ops=[line.strip().split("//")[0] for line in s.split("<lab_keyed_scalar>:")[1].splitlines() if line.strip()]
for line in ops:
    assert not re.search(r"\b(?:[vqdshb][0-9]+|[wx]18)\b",line),line
    assert line.split()[0] in "mov movk movz ldr ldp add adrp eor and lsl lsr ror orr ret".split(),line
'
fi
"$NDK/toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-strip" -o "ikernel$suffix" "$build/ikernel"
