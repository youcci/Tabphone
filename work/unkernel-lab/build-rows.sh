#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Build one experimental Linux relay separately from the original guest kit.
set -euo pipefail
cd "$(dirname "$0")"
variant=${1:-rows}
case "$variant" in
  rows) flag=-DTABPHONE_ROW_READS=1 ;;
  completions) flag=-DTABPHONE_COMPLETIONS=1 ;;
  *) echo "Use rows or completions" >&2; exit 1 ;;
esac
mkdir -p tmp
"${LINUX_CLANG:-/opt/homebrew/opt/llvm/bin/clang}" -target aarch64-linux-gnu -O2 -Wall -Werror \
 "$flag" -I. -fno-stack-protector -ffreestanding -fno-builtin -nostdlib -static \
 -fuse-ld=lld -Wl,-s ../virtual-metal/link.c -o "tmp/$variant-link"
python3 - "$variant" <<'PY'
import io, pathlib, sys, tarfile
variant=sys.argv[1]
replacement = pathlib.Path(f'tmp/{variant}-link').read_bytes()
with tarfile.open('../virtual-metal/build/device.tar') as src, tarfile.open(f'tmp/{variant}.tar','w',format=tarfile.USTAR_FORMAT) as out:
    hits = 0
    for member in src:
        assert member.isfile()
        if member.name=='metal-link':
            member.size=len(replacement)
            out.addfile(member,io.BytesIO(replacement))
            hits+=1
        else:
            out.addfile(member,src.extractfile(member))
    assert hits==1
PY
mv "tmp/$variant.tar" "device-$variant.tar"
