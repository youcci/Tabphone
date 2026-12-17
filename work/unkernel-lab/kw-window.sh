#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Run inside the same Linux ARM64 container as kw-rebuild.sh.
set -euo pipefail
for name in window still stream; do
  clang-22 -D"${name^^}" -nostdlib -static -fuse-ld=lld-22 -Wl,-z,max-page-size=4096 -o "$name.elf" kw-window.S
  expected=1621622784
  if [[ "$name" == still ]]; then expected=1620836352; fi
  actual=$(./"$name.elf")
  echo "$name: $actual"
  test "$actual" = "$expected"
done
