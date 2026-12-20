#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Reproducible static ARM64 Linux (musl) build of ikernel-0.3.1-v7 using Docker
# (tabphone-kw-dev:local zig c++) + Rust libtabphone_fp.a (aarch64-unknown-linux-musl).
# Static musl produces a lean 1.3 MiB binary (24% smaller than Bionic 1.7 MiB and
# 41% smaller than static glibc 2.2 MiB) with lower malloc/pthread/TLS overhead
# under Wasm-emulated ARM64. Keeps all existing frozen ikernel-* binaries untouched.
set -euo pipefail
cd "$(dirname "$0")"

rev=bd87e21b3bb9a41fcab53dddb2c9ccc596fe2065
source_dir=tmp/carryseed-new
if [[ ! -d "$source_dir" ]]; then
  git init -q "$source_dir"
  git -C "$source_dir" fetch --depth 1 https://github.com/everettjf/carryseed.git "$rev"
  git -C "$source_dir" checkout -q --detach FETCH_HEAD
fi
test "$(git -C "$source_dir" rev-parse HEAD)" = "$rev"

# 1. Build Linux ARM64 musl staticlib libtabphone_fp.a (vetro-cpu FP16 fallback)
cargo +nightly-2026-10-25 build --manifest-path fp/Cargo.toml --release \
  --target aarch64-unknown-linux-musl -Zbuild-std=std,panic_abort

# 2. Stage isolated Carryseed 0.3.1 + fast + foreground + scalar + forksafe + v7 ports
src="tmp/src-0.3.1-fast-foreground-scalar-forksafe-v7"
rm -rf "$src"
mkdir -p "$src"
cp -Rp "$source_dir/CMakeLists.txt" "$source_dir/kernel" "$src/"
cp fp16.inc "$src/kernel/"

# Apply baseline commpage + fp16 hooks (identical to build-ikernel.sh)
python3 - "$src" <<'PY'
from pathlib import Path
import sys
kernel = Path(sys.argv[1]) / 'kernel'
p = kernel / 'commpage.cpp'
s = p.read_text()
entry = 'uint64_t cntvct() {'
assert s.count(entry) == 1
p.write_text(s.replace(entry, entry + '''
  if (cntfrq() == 1000000000ULL) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts)) fatal("missing monotonic time");
    return static_cast<uint64_t>(ts.tv_sec) * 1000000000ULL + ts.tv_nsec;
  }'''))

p = kernel / 'isa_compat.cpp'
s = p.read_text()
where = '// FJCVTZS truncates'
early = '  if (!g_jscvt && !g_address_pac && !g_generic_pac && !g_rcpc && !g_sha3) return false;\n'
call = '  return rewritten_meanwhile(m.pc);'
assert s.count(where) == 1 and s.count(early) == 1 and s.count(call) == 1
s = s.replace(where, '#include "fp16.inc"\n\n' + where).replace(early, '').replace(call, '''  if (half_instruction(m, insn)) return true;
  if (rewritten_meanwhile(m.pc)) return true;
  logf("ikernel: unsupported instruction %08x", insn);
  return false;''')
p.write_text(s)
PY

python3 fast-build.py "$src"
python3 fork-safe.py "$src"
python3 v7-ikernel.py "$src"

# Link our Linux arm64 musl staticlib cleanly inside container
cp fp/target/aarch64-unknown-linux-musl/release/libtabphone_fp.a "$src/libtabphone_fp.a"
echo 'target_link_libraries(ikernel PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/libtabphone_fp.a" pthread dl)' >> "$src/CMakeLists.txt"

# 3. Compile static ARM64 musl ELF inside tabphone-kw-dev:local via zig c++
docker run --rm --cpus=8 --memory=8g \
  -v "$PWD/$src:/src" \
  tabphone-kw-dev:local bash -euo pipefail -c '
    export PATH="/build/vendor/toolchain/zig:$PATH"
    cat > /tmp/zcc << "ZCC"
#!/bin/sh
for a in "$@"; do
  case "$a" in
    -march=armv8-a+lse) a="-mcpu=generic+lse" ;;
  esac
  set -- "$@" "$a"
  shift
done
exec zig cc -target aarch64-linux-musl -D_LARGEFILE64_SOURCE "$@"
ZCC
    cat > /tmp/zcxx << "ZCXX"
#!/bin/sh
for a in "$@"; do
  case "$a" in
    -march=armv8-a+lse) a="-mcpu=generic+lse" ;;
  esac
  set -- "$@" "$a"
  shift
done
exec zig c++ -target aarch64-linux-musl -D_LARGEFILE64_SOURCE "$@"
ZCXX
    chmod +x /tmp/zcc /tmp/zcxx
    cmake -S /src -B /tmp/build -G Ninja -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_C_COMPILER=/tmp/zcc -DCMAKE_CXX_COMPILER=/tmp/zcxx \
      -DCMAKE_ASM_COMPILER=/tmp/zcc -DCMAKE_EXE_LINKER_FLAGS="-static"
    cmake --build /tmp/build --parallel 8
    llvm-objdump-22 --no-show-raw-insn --no-leading-addr --disassemble-symbols=lab_keyed_scalar /tmp/build/ikernel | python3 -c "
import re,sys
s=sys.stdin.read()
assert \"<lab_keyed_scalar>:\" in s and re.search(r\"\\bret\\b\",s), \"Missing scalar operation\"
ops=[line.strip().split(\"//\")[0] for line in s.split(\"<lab_keyed_scalar>:\")[1].splitlines() if line.strip()]
for line in ops:
    assert not re.search(r\"\\b(?:[vqdshb][0-9]+|[wx]18)\\b\",line),line
    assert line.split()[0] in \"mov movk movz ldr ldp add adrp eor and lsl lsr ror orr ret\".split(),line
print(\"Verified lab_keyed_scalar:\", len(ops), \"clean scalar ops\")
"
    llvm-strip-22 -o /src/ikernel-v7 /tmp/build/ikernel
    ls -lh /src/ikernel-v7
'

cp "$src/ikernel-v7" ikernel-0.3.1-v7
chmod +x ikernel-0.3.1-v7
shasum -a 256 ikernel-0.3.1-v7 | tee ikernel-0.3.1-v7.sha256
ls -lh ikernel-0.3.1-v7
