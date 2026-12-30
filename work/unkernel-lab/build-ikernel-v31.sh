#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Reproducible static ARM64 Linux (musl) build of ikernel-0.3.1-v31 using Docker
# (tabphone-ikernel-dev:local zig 0.16.0 c++) + Rust libtabphone_fp.a.
# V31_WL_KNOTE_REREG, V31_VOUCHER_CANON, V31_CHRONOD_WIDGET_DEBUG, V31_IOKIT_BINPARSER_OFF,
# V31_GPU_LOCK_AUDIT, V31_LEAN_SERVICES and V31_JETSAM default to 1. All at 0 is
# ikernel-0.3.1-v30 byte for byte. The V29_* and V30_* defaults are v30's.
# Set IKERNEL_TESTS=1 to run native tests (v28, v29, v30, and v31) as well.
set -euo pipefail
cd "$(dirname "$0")"

rev=bd87e21b3bb9a41fcab53dddb2c9ccc596fe2065
root=$(git rev-parse --show-toplevel)
common=$(git rev-parse --path-format=absolute --git-common-dir)
main_root=$(dirname "$common")
source_dir=tmp/carryseed-new
if [[ ! -d "$source_dir" ]]; then
  # A linked worktree may share a pinned, read-only source checkout with main.
  shared_ref="$main_root/work/unkernel-lab/tmp/cs-ref"
  if [[ -d tmp/cs-ref ]]; then
    source_dir=tmp/cs-ref
  elif [[ -d "$shared_ref" ]] && [[ "$(git -C "$shared_ref" rev-parse HEAD)" = "$rev" ]]; then
    source_dir="$shared_ref"
  else
    git init -q "$source_dir"
    git -C "$source_dir" fetch --depth 1 https://github.com/everettjf/carryseed.git "$rev"
    git -C "$source_dir" checkout -q --detach FETCH_HEAD
  fi
fi
test "$(git -C "$source_dir" rev-parse HEAD)" = "$rev"

# Rust embeds absolute Vetro source paths in panic locations. Use the same
# paths as v28 in a linked worktree, including when Cargo already has a cache.
if [[ "$root" != "$main_root" ]]; then
  export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }--remap-path-prefix=$root=$main_root"
fi
if [[ "$root" != "$main_root" || ! -f fp/target/aarch64-unknown-linux-musl/release/libtabphone_fp.a ]]; then
  cargo +nightly-2026-10-25 build --locked --manifest-path fp/Cargo.toml --release \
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

out_name="${IKERNEL_OUT:-ikernel-0.3.1-v31}"
src=$(mktemp -d "tmp/src-0.3.1-fast-foreground-scalar-mach-forksafe-v31.XXXXXX")
trap 'rm -rf "$src"' EXIT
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

# v7-ikernel.py replaces uses of this constant with max_constrained_workers().
p = kernel / 'threads.cpp'
s = p.read_text()
old = 'constexpr int kMaxConstrained = 64;'
assert s.count(old) == 1
p.write_text(s.replace(old, '[[maybe_unused]] ' + old))

# Zig 0.16 musl's CMSG_NXTHDR compares size_t with a pointer difference.
# Scope the diagnostic to the three system macro expansions, not the loop bodies.
for name in ('bsd_net.cpp', 'gpu.cpp', 'torch.cpp'):
    p = kernel / name
    lines = p.read_text().splitlines(keepends=True)
    i, = (i for i, line in enumerate(lines) if 'CMSG_NXTHDR(' in line)
    lines[i] = ('#pragma clang diagnostic push\n'
                '#pragma clang diagnostic ignored "-Wsign-compare"\n'
                + lines[i] + '#pragma clang diagnostic pop\n')
    p.write_text(''.join(lines))
PY

python3 fast-build.py "$src"
python3 fork-safe.py "$src"
python3 v7-ikernel.py "$src"
python3 v12-ikernel.py "$src"
python3 v13-ikernel.py "$src"
python3 v14-ikernel.py "$src"
python3 v15-ikernel.py "$src"
python3 v28-ikernel.py "$src"
if [[ "${IKERNEL_TESTS:-0}" == 1 ]]; then
  # Test all paths without enabling diagnostics in the requested binary. The two swap
  # diagnostics exclude each other, so v28's and v29's tests have a tree of their own.
  mkdir "$src/tests" "$src/tests30"
  cp -R "$src/kernel" test-v{28,29}-ikernel.cpp "$src/tests/"
  cp -R "$src/kernel" test-v{30,31}-ikernel.cpp "$src/tests30/"
  v30_all=(V30_KQ_NONBLOCK=1 V30_WORKQ_RETIRE=1 V30_PTHREAD_OFFSETS=1 V30_METAL_LIFETIME=1
           V30_GETATTR_FAST=1 V30_IPC_HDR_FAST=1)
  v31_all=(V31_WL_KNOTE_REREG=1 V31_VOUCHER_CANON=1 V31_CHRONOD_WIDGET_DEBUG=1
           V31_IOKIT_BINPARSER_OFF=1 V31_GPU_LOCK_AUDIT=1 V31_LEAN_SERVICES=1 V31_JETSAM=1)
  V29_MAIN_THREAD_PIN=1 V29_TIMER_HEAP=1 V29_IPC_FAST=1 V29_HID_DIAG=1 \
    python3 v29-ikernel.py "$src/tests"
  env "${v30_all[@]}" V29_HID_DIAG=1 V29_IPC_FAST=1 V30_SWAP_DIAG=0 python3 v30-ikernel.py "$src/tests"
  env "${v31_all[@]}" python3 v31-ikernel.py "$src/tests"
  V29_MAIN_THREAD_PIN=0 V29_TIMER_HEAP=1 V29_IPC_FAST=1 V29_HID_DIAG=0 \
    python3 v29-ikernel.py "$src/tests30"
  env "${v30_all[@]}" V29_HID_DIAG=0 V29_IPC_FAST=1 V30_SWAP_DIAG=1 python3 v30-ikernel.py "$src/tests30"
  env "${v31_all[@]}" python3 v31-ikernel.py "$src/tests30"
fi
python3 v29-ikernel.py "$src"
python3 v30-ikernel.py "$src"
python3 v31-ikernel.py "$src"

cp fp/target/aarch64-unknown-linux-musl/release/libtabphone_fp.a "$src/libtabphone_fp.a"
echo 'target_link_libraries(ikernel PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/libtabphone_fp.a" pthread dl)' >> "$src/CMakeLists.txt"

docker run --rm --platform linux/arm64 --cpus=4 --memory=4g \
  -e V28_ULOCK_FAST="${V28_ULOCK_FAST:-1}" \
  -e V28_STACK_FASTSVC="${V28_STACK_FASTSVC:-1}" \
  -v "$PWD/$src:/src" \
  "$image" bash -euo pipefail -c '
    if [[ -d /src/tests ]]; then
      cd /src/tests
      flags=(-std=c++20 -O2 -Wall -Werror -pthread -Ikernel -ffunction-sections -fdata-sections -Wl,--gc-sections)
      g++ "${flags[@]}" test-v28-ikernel.cpp -o /tmp/test-v28
      /tmp/test-v28
      g++ "${flags[@]}" -DV29_TEST_PIN test-v29-ikernel.cpp kernel/{threads,log}.cpp -o /tmp/test-affinity
      /tmp/test-affinity
      g++ "${flags[@]}" test-v29-ikernel.cpp kernel/{shm,log}.cpp -o /tmp/test-v29
      /tmp/test-v29

      # v30 & v31 link the whole kernel. The build below holds the kernel to its warnings with Clang;
      # GCC has others, so here only the tests themselves are held to them.
      cd /src/tests30
      wrap=stat,lstat,_ZN6idroid3shm5allocEm,_ZN6idroid3shm4freeEPv
      wrap+=,_ZN6idroid3gpu10event_waitEmmjPm,_ZN6idroid3gpu12event_signalEmm
      wrap+=,_ZN6idroid3gpu15present_surfaceEjPbmm
      wrap+=,_ZN6idroid3gpu21present_surface_fusedEjmmmmjmmPbS1_S1_S1_
      common=(-std=c++20 -O1 -g -march=armv8-a+lse -DTABPHONE_HALF_RUN=1 -pthread)
      for variant in plain sanitized; do
        san=()
        [[ $variant = plain ]] || san=(-fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer)
        out=/tmp/v31-$variant
        mkdir "$out"
        find kernel -maxdepth 1 \( -name "*.cpp" -o -name "*.S" \) ! -name main.cpp -printf "%f\n" |
          xargs -P 4 -I{} g++ "${common[@]}" "${san[@]}" -w -fno-exceptions -fno-rtti \
            -ffunction-sections -fdata-sections -c kernel/{} -o "$out/{}.o"
        ar rcs "$out/kernel.a" "$out"/*.o
        link=("$out/kernel.a" /src/libtabphone_fp.a -ldl)
        strict=("${common[@]}" "${san[@]}" -Wall -Wextra -Werror -isystem kernel)
        pids=()
        g++ "${strict[@]}" "-Wl,--wrap=${wrap//,/,--wrap=}" test-v30-ikernel.cpp "${link[@]}" -o "$out/test30" & pids+=($!)
        g++ "${strict[@]}" -DV30_TEST_GPU test-v30-ikernel.cpp "${link[@]}" -o "$out/test30-gpu" & pids+=($!)
        g++ "${strict[@]}" test-v31-ikernel.cpp "${link[@]}" -o "$out/test31" & pids+=($!)
        g++ "${strict[@]}" -DV31_TEST_PROC -Wl,--wrap=clock_gettime test-v31-ikernel.cpp "${link[@]}" -o "$out/test31-proc" & pids+=($!)
        g++ "${strict[@]}" -DV31_TEST_GPU test-v31-ikernel.cpp "${link[@]}" -o "$out/test31-gpu" & pids+=($!)
        for p in "${pids[@]}"; do wait "$p"; done
        echo "v30 tests, $variant:"
        "$out/test30"
        "$out/test30-gpu"
        echo "v31 tests, $variant:"
        "$out/test31"
        "$out/test31-proc"
        "$out/test31-gpu"
      done
      /tmp/v31-sanitized/test30 heap
      /tmp/v31-plain/test30 bench
      cd /
    fi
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
      -DCMAKE_CXX_COMPILER=/tmp/zcxx -DCMAKE_CXX_FLAGS="-Werror" \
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
echo "Built ${out_name} ($(wc -c < "$out_name" | tr -d ' ') bytes): $(cat "${out_name}.sha256")"
