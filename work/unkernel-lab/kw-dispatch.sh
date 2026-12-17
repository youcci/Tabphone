#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
for entries in 8 64 1024; do
  name="dispatch$entries"
  clang-22 -DN="$entries" -nostdlib -static -fuse-ld=lld-22 -Wl,-z,max-page-size=4096 -o "$name.elf" kw-dispatch.S
  expected=$((524288 * (entries + 21)))
  actual=$(./"$name.elf")
  test "$actual" = "$expected"
  echo "$name sum $actual"
done
for shape in colliding separate isolatedConflict isolatedSeparate; do
  defs=()
  if [[ "$shape" == colliding || "$shape" == isolatedConflict ]];then defs+=(-DCOLLIDE);fi
  if [[ "$shape" == isolated* ]];then defs+=(-DISOLATE);fi
  clang-22 "${defs[@]}" -nostdlib -static -fuse-ld=lld-22 -Wl,-z,max-page-size=4096 -o "$shape.elf" kw-conflict.S
  test "$(./"$shape.elf")" = "$((15 * (524288 * 3 + 2048 * 7)))"
  python3 - "$shape" <<'PY'
import sys,subprocess
shape=sys.argv[1]
rows=subprocess.check_output(['llvm-nm-22',shape+'.elf'],text=True).splitlines()
pcs=[int(r.split()[0],16) for r in rows if r.split()[-1] in ('one','two','three','four')]
entry,=[int(r.split()[0],16) for r in rows if r.split()[-1]=='_start']
def index(pc):return ((pc>>1)^(pc>>15)) & 16383
indices=[index(pc) for pc in pcs]
counter=index(entry+48)
assert len(indices)==4 and len(set(indices))==(1 if shape in ('colliding','isolatedConflict') else 4)
if shape.startswith('isolated'):
    assert not set(indices).intersection(index(entry+i) for i in range(0,128,4))
else:
    assert counter in indices
print(shape,indices,'loop counter',counter)
PY
done
