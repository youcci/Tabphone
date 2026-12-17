#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-only
# Inside the disposable kw-rebuild container, after the reference build.
# Keep the exact ARM64 emulator, instruction slices and guest clocks. Give
# the host's device worker more frequent opportunities to run callbacks.
set -euo pipefail
cd /build
export KSRC=/build/vendor/src/linux-wasm-kernel KW_BUILD=/build/vendor/build
export KWEMU_SMP="$KW_BUILD/core-base/lib/libkwemu.a"
test -s "$KWEMU_SMP"
source_file="$KSRC/arch/wasm/kernel/traps.c"
echo "8732ecf27e72b97fc99496cc1cc28fd6805c6bd1f70df10de87ff157015f16eb  $source_file" |sha256sum -c -
backup=$(mktemp)
cp "$source_file" "$backup"
restore_traps_source() {
  cp "$backup" "$source_file"
  rm "$backup"
}
trap restore_traps_source EXIT
python3 - "$source_file" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1])
s=p.read_text()
original="bool yield = now - last_yield_ns >= KW_YIELD_NS;"
if s.count(original)!=1:
    raise ValueError("Check host yield policy")
s=s.replace(original,'''/* Only CPU 0 owns the browser device queues. Keep the existing
     * yield point after IRQ handling and the normal secondary CPU policy.
     * User mode can return on a different CPU after handling an IRQ. */
    u64 interval = IS_ENABLED(CONFIG_SMP) && !raw_smp_processor_id()
        ? 2 * NSEC_PER_MSEC : KW_YIELD_NS;
    bool yield = now - last_yield_ns >= interval;'''.replace("    ","\t"))
p.write_text(s)
PY
bash kernel/build.sh smp
cp "$KW_BUILD/kernel-smp/vmlinux32.wasm" devices.wasm
sha256sum devices.wasm
if cmp -s base.wasm devices.wasm; then echo 'Device kernel was not rebuilt' >&2; exit 1; fi
