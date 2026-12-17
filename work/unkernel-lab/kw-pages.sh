#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Run in the Linux ARM64 build container.
set -euo pipefail
for count in 128 1024 3072; do
  name=pages$count
  clang-22 -DPAGES="$count" -nostdlib -static -fuse-ld=lld-22 -Wl,-z,max-page-size=4096 -o "$name.elf" kw-pages.S
  expected=$((393216 * (count + 11)))
  actual=$(./"$name.elf")
  echo "$name: $actual"
  test "$actual" = "$expected"
done
