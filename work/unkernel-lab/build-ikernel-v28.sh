#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Reproducible static ARM64 Linux (musl) build of ikernel-0.3.1-v28 using Docker
# (tabphone-ikernel-dev:local zig 0.16.0 c++) + Rust libtabphone_fp.a.
set -euo pipefail
cd "$(dirname "$0")"

rev=bd87e21b3bb9a41fcab53dddb2c9ccc596fe2065
source_dir=tmp/carryseed-new
if [[ ! -d "$source_dir" ]]; then
  if [[ -d tmp/cs-ref ]]; then
    source_dir=tmp/cs-ref
  else
    git init -q "$source_dir"
    git -C "$source_dir" fetch --depth 1 https://github.com/everettjf/carryseed.git "$rev"
    git -C "$source_dir" checkout -q --detach FETCH_HEAD
  fi
fi
test "$(git -C "$source_dir" rev-parse HEAD)" = "$rev"

if [[ ! -f fp/target/aarch64-unknown-linux-musl/release/libtabphone_fp.a ]]; then
  cargo +nightly-2026-10-25 build --manifest-path fp/Cargo.toml --release \
    --target aarch64-unknown-linux-musl -Zbuild-std=std,panic_abort
fi

image="${IKERNEL_DOCKER_IMAGE:-tabphone-ikernel-dev:local}"
if ! docker image inspect "$image" >/dev/null 2>&1; then
  if docker image inspect tabphone-kw-dev:local >/dev/null 2>&1; then
    image=tabphone-kw-dev:local
  else
    echo "Missing Docker build image ($image). Build tabphone-ikernel-dev:local first." >&2
    exit 1
  fi
fi

out_name="${IKERNEL_OUT:-ikernel-0.3.1-v28}"
src="tmp/src-0.3.1-fast-foreground-scalar-mach-forksafe-v28-$$"
trap 'rm -rf "$src"' EXIT
rm -rf "$src"
mkdir -p "$src"
cp -Rp "$source_dir/CMakeLists.txt" "$source_dir/kernel" "$src/"
cp fp16.inc "$src/kernel/"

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
python3 v12-ikernel.py "$src"
python3 v13-ikernel.py "$src"
python3 v14-ikernel.py "$src"
python3 v15-ikernel.py "$src"
python3 v28-ikernel.py "$src"

cp fp/target/aarch64-unknown-linux-musl/release/libtabphone_fp.a "$src/libtabphone_fp.a"
echo 'target_link_libraries(ikernel PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/libtabphone_fp.a" pthread dl)' >> "$src/CMakeLists.txt"

docker run --rm --platform linux/arm64 --cpus=4 --memory=4g \
  -e V28_ULOCK_FAST="${V28_ULOCK_FAST:-1}" \
  -e V28_STACK_FASTSVC="${V28_STACK_FASTSVC:-1}" \
  -v "$PWD/$src:/src" \
  "$image" bash -euo pipefail -c '
    if [[ -d /build/vendor/toolchain/zig ]]; then
      export PATH="/build/vendor/toolchain/zig:$PATH"
    fi
    OBJDUMP=$(command -v llvm-objdump-22 || command -v llvm-objdump || command -v objdump)
    STRIP=$(command -v llvm-strip-22 || command -v llvm-strip || command -v strip)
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
    cmake --build /tmp/build --parallel 4
    "$OBJDUMP" --no-show-raw-insn --no-leading-addr --disassemble-symbols=lab_keyed_scalar /tmp/build/ikernel | python3 -c "
import re,sys
s=sys.stdin.read()
assert \"<lab_keyed_scalar>:\" in s and re.search(r\"\\bret\\b\",s), \"Missing scalar operation\"
ops=[line.strip().split(\"//\")[0] for line in s.split(\"<lab_keyed_scalar>:\")[1].splitlines() if line.strip()]
for line in ops:
    assert not re.search(r\"\\b(?:[vqdshb][0-9]+|[wx]18)\\b\",line),line
    assert line.split()[0] in \"mov movk movz ldr ldp add adrp eor and lsl lsr ror orr ret\".split(),line
print(\"Verified lab_keyed_scalar:\", len(ops), \"clean scalar ops\")
"
    "$OBJDUMP" --no-show-raw-insn --no-leading-addr --disassemble-symbols=idroid_fast_svc_entry /tmp/build/ikernel | python3 -c "
import os,sys
s=sys.stdin.read()
assert \"<idroid_fast_svc_entry>:\" in s, \"Missing idroid_fast_svc_entry\"
assert \"#0x174\" in s or \"#372\" in s, \"Missing B_thread_selfid fast-SVC dispatch\"
if os.environ.get(\"V28_STACK_FASTSVC\", \"1\") != \"0\":
    for h, d in ((\"#0x27\", \"#39\"), (\"#0x18\", \"#24\"), (\"#0x19\", \"#25\"), (\"#0x2f\", \"#47\"), (\"#0x2b\", \"#43\")):
        assert h in s or d in s, f\"Missing fast-SVC immediate {h}/{d} in idroid_fast_svc_entry\"
    assert \"#0x147\" not in s and \"#327\" not in s, \"B_issetugid must not stay on fast-SVC\"
    print(\"Verified idroid_fast_svc_entry includes B_thread_selfid + getppid/getuid/geteuid/getgid/getegid\")
else:
    print(\"Verified idroid_fast_svc_entry includes B_thread_selfid\")
"
    if [[ "${V28_ULOCK_FAST:-1}" != "0" ]]; then
      NM=$(command -v llvm-nm-22 || command -v llvm-nm || command -v nm)
      RANGE=$("$NM" /tmp/build/ikernel | python3 -c "
import sys
syms={}
for line in sys.stdin:
    parts=line.split()
    if len(parts)>=3 and parts[2] in (\"idroid_guest_word_fault_lo\",\"idroid_guest_load_acq\",\"idroid_guest_word_fault_hi\"):
        syms[parts[2]]=int(parts[0],16)
assert len(syms)==3, f\"Missing fault symbols: {syms}\"
assert syms[\"idroid_guest_word_fault_lo\"] <= syms[\"idroid_guest_load_acq\"] < syms[\"idroid_guest_word_fault_hi\"], syms
print(hex(syms[\"idroid_guest_word_fault_lo\"]), hex(syms[\"idroid_guest_word_fault_hi\"]))
")
      read -r FLO FHI <<< "$RANGE"
      "$OBJDUMP" --no-show-raw-insn -d --start-address="$FLO" --stop-address="$FHI" /tmp/build/ikernel | python3 -c "
import sys
s=sys.stdin.read()
assert \"ldar\" in s and \"ldaxr\" in s, f\"Missing ldar/ldaxr in fault window:\n{s}\"
print(\"Verified idroid_guest_load_acq + cas32 inside fault recovery window\", \"$FLO..$FHI\")
"
    fi
    "$STRIP" -o /src/ikernel-out /tmp/build/ikernel
    ls -lh /src/ikernel-out
  '

cp "$src/ikernel-out" "$out_name"
chmod 755 "$out_name"
shasum -a 256 "$out_name" > "${out_name}.sha256"
echo "Built ${out_name} ($(stat -f%z "$out_name") bytes): $(cat "${out_name}.sha256")"
