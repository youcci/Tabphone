#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
for shape in neighbors departing; do
  options=()
  expected=$((24 * (49152 + 24576) * 15))
  if [[ "$shape" == departing ]];then
    options=(-DEARLY=1)
    expected=$((24 * (49152 + 4096) * 15))
  fi
  clang-22 -nostdlib -static -fuse-ld=lld-22 -Wl,-z,max-page-size=4096 "${options[@]}" -o "$shape.elf" kw-near.S
  actual=$(./"$shape.elf")
  test "$actual" = "$expected"
  echo "$shape checksum $expected"
done
