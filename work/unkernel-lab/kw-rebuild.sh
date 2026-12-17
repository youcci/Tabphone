#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Build the SMP kernels from an isolated Linux ARM64 copy. The unkernel
# Git checkout, phone images and host compiler installation stay untouched.
set -euo pipefail
cd "$(dirname "$0")"
rev=865724bf6140b5d5edeb31db6306db4a5afd8d74
test "$(git -C vendor rev-parse HEAD)" = "$rev"
container=$(docker run -d --rm --cpus=5 --memory=10g --pids-limit=1024 -w /build \
  ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd sleep infinity)
cleanup_kw_build() { docker stop -t 2 "$container" >/dev/null || true; }
trap cleanup_kw_build EXIT
git -C vendor archive "$rev" | docker exec -i "$container" tar xf -
for source in kw-toolchain.sh kw-wide.py kw-wide-test.zig kw-linear.py kw-linear-test.zig kw-layout.sh kw-retain.py kw-retain-test.zig kw-moves.py kw-moves-test.zig kw-history.py kw-history-test.zig kw-pairs.py kw-runs.py kw-runs-test.zig kw-span.py kw-span-test.zig kw-span.inc kw-slide.py kw-slide.inc kw-slide-test.zig kw-broadcast.py kw-broadcast.inc kw-broadcast-test.zig kw-xlate.py kw-xlate.inc kw-xlate-test.zig kw-pages.S kw-pages.sh kw-window.sh kw-window.S kw-stack.S; do docker cp "$source" "$container:/build/$source"; done
variants='base linear wide'
if test "${KW_HEAT:-0}" = 1; then
  for file in kw-heat.py kw-heat.inc kw-heat-test.zig;do docker cp "$file" "$container:/build/$file";done
fi
docker cp kw-devices.sh "$container:/build/kw-devices.sh"
if test "${KW_DIAGNOSTICS:-0}" = 1; then variants='base stats linear wide'; fi
if test "${KW_BROADCAST:-0}" = 1; then
  variants="$variants broadcast"
  if test "${KW_DIAGNOSTICS:-0}" = 1; then variants="$variants bstats"; fi
fi
if test "${KW_XLATE:-0}" = 1; then
  variants="$variants xlate"
  if test "${KW_DIAGNOSTICS:-0}" = 1; then variants="$variants xstats"; fi
fi
if test "${KW_SLIDE:-0}" = 1; then
  variants="$variants slide"
  if test "${KW_DIAGNOSTICS:-0}" = 1; then variants="$variants slidestats"; fi
fi
if test "${KW_SPAN:-0}" = 1; then variants="$variants span"; fi
if test "${KW_RUNS:-0}" = 1; then variants="$variants runs"; fi
if test "${KW_PAIRS:-0}" = 1; then variants="$variants pairs"; fi
if test "${KW_RING:-0}" = 1; then variants="$variants ring"; fi
if test "${KW_RETAIN:-0}" = 1; then variants="$variants retain"; fi
if test "${KW_HISTORY:-0}" = 1; then variants="$variants history"; fi
if test "${KW_MOVES:-0}" = 1; then variants="$variants moves"; fi
if test "${KW_LAYOUT:-0}" = 1; then variants="base compact split ${variants#base }"; fi
if test "${KW_DEVICES:-0}" = 1; then variants="$variants devices"; fi
if test "${KW_GUARD:-0}" = 1; then
  KW_SPARE=1
  for file in kw-guard.py kw-guard-test.zig;do docker cp "$file" "$container:/build/$file";done
fi
if test "${KW_SPARE:-0}" = 1; then
  KW_REMAP=1
  for file in kw-spare.py kw-spare-test.zig;do docker cp "$file" "$container:/build/$file";done
fi
if test "${KW_REMAP:-0}" = 1; then
  KW_FOLD=1
  for file in kw-remap.py kw-remap-test.zig kw-conflict.S kw-dispatch.S kw-dispatch.sh;do docker cp "$file" "$container:/build/$file";done
fi
if test "${KW_REASONS:-0}" = 1; then
  KW_SCHED=1
  for file in kw-reasons.py kw-reasons-test.zig;do docker cp "$file" "$container:/build/$file";done
fi
if test "${KW_STACK:-0}" = 1 || test "${KW_NEAR:-0}" = 1 || test "${KW_REASONS:-0}" = 1; then KW_FOLD=1; fi
if test "${KW_HEAT:-0}" = 1 || test "${KW_FOLD:-0}" = 1; then variants="$variants base262"; fi
if test "${KW_HEAT:-0}" = 1; then variants="$variants heat"; fi
if test "${KW_FOLD:-0}" = 1 || test "${KW_SCHED:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-compare.S;do docker cp "$file" "$container:/build/$file";done
  variants="$variants fold"
fi
if test "${KW_REMAP:-0}" = 1; then variants="$variants remap";fi
if test "${KW_SPARE:-0}" = 1; then variants="$variants spare";fi
if test "${KW_GUARD:-0}" = 1; then variants="$variants guard";fi
if test "${KW_STACK:-0}" = 1; then
  for file in kw-stack.py kw-stack-test.zig;do docker cp "$file" "$container:/build/$file";done
  variants="$variants stack"
fi
if test "${KW_NEAR:-0}" = 1; then
  for file in kw-near.py kw-near-test.zig kw-near.S kw-near.sh;do docker cp "$file" "$container:/build/$file";done
  variants="$variants near"
fi
if test "${KW_SCHED:-0}" = 1; then
  for file in kw-sched.sh kw-sched.inc;do docker cp "$file" "$container:/build/$file";done
  variants="$variants sched"
  if test "${KW_NEAR:-0}" = 1; then variants="$variants near-sched";fi
  if test "${KW_REASONS:-0}" = 1; then variants="$variants reasons";fi
fi
docker exec -e DEBIAN_FRONTEND=noninteractive -e KW_VARIANTS="$variants" -i "$container" bash -seu <<'BUILD'
set -o pipefail
apt-get update -qq
apt-get install --no-install-recommends -y ca-certificates git curl xz-utils zstd gzip tar bzip2 unzip python3 make gcc g++ libc6-dev libssl-dev libelf-dev flex bison bc m4 cmake ninja-build llvm-22-dev clang-22 libzstd-dev libedit-dev zlib1g-dev libxml2-dev pkg-config lld-22 qemu-user
(
  cd /tmp
  d=node-v24.22.2-linux-arm64
  mkdir -p /build/vendor/toolchain/node
  curl -fsSL --retry 2 "https://nodejs.org/dist/v24.22.2/$d.tar.xz" -o "$d.tar.xz"
  curl -fsSL --retry 2 https://nodejs.org/dist/v24.22.2/SHASUMS256.txt |grep "  $d.tar.xz$" |sha256sum -c -
  tar xf "$d.tar.xz" --strip-components=1 -C /build/vendor/toolchain/node "$d/bin/node"
)
export PATH=/usr/lib/llvm-22/bin:/build/vendor/toolchain/zig:/build/vendor/toolchain/node/bin:$PATH
export LINUX_REPO=https://github.com/gregkh/linux.git KW_EXTRA_CONFIG=android.config JOBS=5
bash kw-toolchain.sh
python3 kw-wide.py /wide
if [[ " $KW_VARIANTS " == *' ring '* ]]; then python3 kw-wide.py /ring --ring; fi
python3 kw-linear.py /linear
if [[ " $KW_VARIANTS " == *' heat '* ]]; then python3 kw-heat.py /heat; fi
if [[ " $KW_VARIANTS " == *' fold '* ]]; then python3 kw-fold.py /fold; fi
if [[ " $KW_VARIANTS " == *' stack '* ]]; then python3 kw-stack.py /stack; fi
if [[ " $KW_VARIANTS " == *' near '* ]]; then python3 kw-near.py /near; fi
if [[ " $KW_VARIANTS " == *' remap '* ]]; then python3 kw-remap.py /remap; fi
if [[ " $KW_VARIANTS " == *' spare '* ]]; then python3 kw-spare.py /spare; fi
if [[ " $KW_VARIANTS " == *' guard '* ]]; then python3 kw-guard.py /guard; fi
if [[ " $KW_VARIANTS " == *' broadcast '* ]]; then python3 kw-broadcast.py /broadcast; fi
if [[ " $KW_VARIANTS " == *' xlate '* ]]; then python3 kw-xlate.py /xlate; fi
if [[ " $KW_VARIANTS " == *' slide '* ]]; then python3 kw-slide.py /slide; fi
if [[ " $KW_VARIANTS " == *' span '* ]]; then python3 kw-span.py /span; fi
if [[ " $KW_VARIANTS " == *' runs '* ]]; then python3 kw-runs.py /runs; fi
if [[ " $KW_VARIANTS " == *' pairs '* ]]; then python3 kw-pairs.py /pairs; fi
if [[ " $KW_VARIANTS " == *' history '* ]]; then python3 kw-history.py /history; fi
if [[ " $KW_VARIANTS " == *' moves '* ]]; then python3 kw-moves.py /moves; fi
if [[ " $KW_VARIANTS " == *' retain '* ]]; then python3 kw-retain.py /retain; fi
for name in $KW_VARIANTS; do
  cd /build
  case "$name" in
    reasons)
      python3 kw-reasons.py /reasons
      (cd /reasons && zig build -j4 -Dkwemu-jit=true -Dkwemu-jit-threshold=262144 -Dkwemu-atomics=true -Dkwemu-stats=false --prefix /build/vendor/build/core-reasons &&
        zig build test -j2 -Dkwemu-jit=true -Dkwemu-jit-threshold=262144 --summary all)
      bash kw-sched.sh reasons
      continue;;
    sched|near-sched)
      bash kw-sched.sh "$name"
      continue;;
    devices)
      bash kw-devices.sh
      continue;;
    compact|split)
      bash kw-layout.sh /build/vendor/build/kernel-smp/vmlinux "$name"
      continue;;
  esac
  case "$name" in wide|linear|ring|retain|moves|history|pairs|runs|span|slide|xlate|broadcast|heat|fold|stack|near|remap|spare|guard) cd "/$name";; bstats) cd /broadcast;; xstats) cd /xlate;; slidestats) cd /slide;; esac
  counters=false
  if [[ "$name" == stats || "$name" == slidestats || "$name" == xstats || "$name" == bstats || "$name" == pairs ]]; then counters=true; fi
  export KSRC=/build/vendor/src/linux-wasm-kernel KW_BUILD=/build/vendor/build
  prefix=/build/vendor/build/core-$name
  budget=65536
  if [[ "$name" == base262 || "$name" == heat || "$name" == fold || "$name" == stack || "$name" == near || "$name" == remap || "$name" == spare || "$name" == guard ]]; then budget=262144;fi
  zig build -j4 -Dkwemu-jit=true -Dkwemu-jit-threshold="$budget" -Dkwemu-atomics=true -Dkwemu-stats="$counters" --prefix "$prefix"
  if [[ "$name" != base && "$name" != base262 && "$name" != stats ]]; then
    zig build test -j2 -Dkwemu-jit=true -Dkwemu-jit-threshold="$budget" --summary all
  fi
  # The instruction-only variants keep the kernel ABI and the CPU object size.
  case "$name" in retain|moves|history|pairs|runs|span|slide|slidestats|xlate|xstats|broadcast|bstats|heat|fold|stack|near|remap|spare|guard) cd /build;; esac
  KWEMU_SMP="$prefix/lib/libkwemu.a" bash kernel/build.sh smp
  cp /build/vendor/build/kernel-smp/vmlinux32.wasm "/build/$name.wasm"
  sha256sum "/build/$name.wasm"
done
BUILD
for name in $variants; do
  file=engine-$name.wasm
  docker cp "$container:/build/$name.wasm" "$file"
  shasum -a 256 "$file"|cut -d' ' -f1 >"$file.sha256"
  if [[ "${KW_HARNESS:-0}" == 1 && ( "$name" == base || "$name" == runs || "$name" == span || "$name" == slide || "$name" == xlate || "$name" == base262 || "$name" == heat || "$name" == fold || "$name" == stack || "$name" == near || "$name" == remap || "$name" == spare || "$name" == guard ) ]]; then
    directory="tmp/harness-$name"
    mkdir -p "$directory"
    core="$container:/build/vendor/build/core-$name"
    docker cp "$core/bin/kwemu-harness.wasm" "$directory/interpreter.wasm"
    docker cp "$core/bin/kwemu-harness-jit.wasm" "$directory/jit.wasm"
    if [[ "$name" == base262 && "${KW_FOLD:-0}" == 1 ]]; then
      docker exec "$container" clang-22 -nostdlib -static -fuse-ld=lld-22 -Wl,-z,max-page-size=4096 -o compare.elf kw-compare.S
      test "$(docker exec "$container" ./compare.elf)" = 116391936
      docker cp "$container:/build/compare.elf" "$directory/compare.elf"
      cp tmp/harness-base/{bench,kbench,stack}.elf "$directory/"
    fi
    if [[ "$name" == near || ( "$name" == fold && "${KW_NEAR:-0}" == 1 ) ]]; then
      if [[ "$name" == fold ]]; then docker exec "$container" bash kw-near.sh;fi
      for test in neighbors departing; do docker cp "$container:/build/$test.elf" "$directory/"; done
    fi
    if [[ "$name" == remap || "$name" == spare || "$name" == guard || ( "$name" == fold && "${KW_REMAP:-0}" == 1 ) ]]; then
      if [[ "$name" == fold ]]; then docker exec "$container" bash kw-dispatch.sh;fi
      for test in dispatch8 dispatch64 dispatch1024 colliding separate isolatedConflict isolatedSeparate; do docker cp "$container:/build/$test.elf" "$directory/"; done
    fi
    if [[ "$name" == stack || "$name" == near || "$name" == remap || "$name" == spare || "$name" == guard || ( "$name" == fold && ( "${KW_STACK:-0}" == 1 || "${KW_NEAR:-0}" == 1 || "${KW_REMAP:-0}" == 1 ) ) ]]; then
      cp tmp/harness-base262/{bench,kbench,stack,compare}.elf "$directory/"
    fi
    if [[ "$name" == base ]]; then
      docker exec "$container" clang-22 -nostdlib -static -fuse-ld=lld-22 -Wl,-z,max-page-size=4096 -o stack.elf kw-stack.S
      test "$(docker exec "$container" ./stack.elf)" = 57671680
      docker cp "$container:/build/stack.elf" "$directory/stack.elf"
      docker exec "$container" bash kw-pages.sh
      for test in pages128 pages1024 pages3072; do docker cp "$container:/build/$test.elf" "$directory/"; done
      docker exec "$container" bash kw-window.sh
      for test in still window stream; do docker cp "$container:/build/$test.elf" "$directory/"; done
      for bench in bench kbench; do
        docker cp "$core/guest/a64/$bench.elf" "$directory/$bench.elf"
      done
    fi
  fi
  budget=65536
  if [[ "$name" == base262 || "$name" == heat || "$name" == fold || "$name" == stack || "$name" == near || "$name" == remap || "$name" == spare || "$name" == guard ]]; then budget=262144;fi
  if [[ "$name" == reasons && ! -f tmp/ios-stages.json ]]; then
    # A standalone CPU build has no private guest component map.
    node --input-type=module -e '
      import {readFileSync} from "node:fs";
      const kernel=await WebAssembly.compile(readFileSync(process.argv[1]));
      if(!WebAssembly.Module.exports(kernel).some(e=>e.name==="tp_dispatch"&&e.kind==="global"))
        throw Error("Missing scheduling trace");
    ' "$file"
  elif [[ "$name" == reasons ]]; then
    LAB_ACTIVITY=1 LAB_LIBRARIES=1 LAB_LEADERS=1 LAB_TIMELINE=1 LAB_TELEMETRY=1 LAB_ENGINE="$name" LAB_JIT_BUDGET=262144 node --input-type=module -e 'import {bundle} from "./server.mjs";await bundle()'
  elif [[ "$name" == sched || "$name" == near-sched ]]; then
    LAB_TIMELINE=1 LAB_TELEMETRY=1 LAB_ENGINE="$name" LAB_JIT_BUDGET=262144 node --input-type=module -e 'import {bundle} from "./server.mjs";await bundle()'
  else
    LAB_TELEMETRY=1 LAB_ENGINE="$name" LAB_JIT_BUDGET="$budget" node --input-type=module -e 'import {bundle} from "./server.mjs";await bundle()'
  fi
done
