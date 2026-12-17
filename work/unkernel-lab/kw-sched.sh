#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-only
# Optional traces in the separate SMP build. Always restore the staged
# Linux source so that later variants can reuse it without tracing.
set -euo pipefail
cd /build
export KSRC=/build/vendor/src/linux-wasm-kernel KW_BUILD=/build/vendor/build
case "${1:-sched}" in
  sched) cpu=fold; output=sched;;
  near-sched) cpu=near; output=near-sched;;
  reasons) cpu=reasons; output=reasons;;
  *) echo "Unexpected instrumented CPU" >&2; exit 1;;
esac
export KWEMU_SMP="$KW_BUILD/core-$cpu/lib/libkwemu.a"
test -s "$KWEMU_SMP"
core="$KSRC/kernel/sched/core.c"
makefile="$KSRC/arch/wasm/Makefile"
echo "a27571706007a61758c5f0035257586c9dc3f1426cd069f55af55313a5da204c  $core" | sha256sum -c -
echo "9c001fdee844fba80ee26a7841ad713ca9a3883d10376712b700d181a774b4dd  $makefile" | sha256sum -c -
backup=$(mktemp -d)
cp "$core" "$makefile" "$backup/"
profile="$KSRC/arch/wasm/kernel/prof.c"
records="$KSRC/arch/wasm/include/asm/kwprof.h"
contract="$KSRC/arch/wasm/include/asm/kw_emu.h"
if [[ "$cpu" == reasons ]]; then
  echo "f2649d7d1d1c588fb8cec35b11d9ae16961893782acdbf1a624312e0f99d797c  $profile" | sha256sum -c -
  echo "18b918daf52094d87b25a4e168f44e4e90b42d55db144d2c2968928e378c4221  $records" | sha256sum -c -
  cp "$profile" "$records" "$contract" "$backup/"
fi
restore_schedule_build() {
  cp "$backup/core.c" "$core"
  cp "$backup/Makefile" "$makefile"
  if [[ "$cpu" == reasons ]]; then
    cp "$backup/prof.c" "$profile"
    cp "$backup/kwprof.h" "$records"
    cp "$backup/kw_emu.h" "$contract"
    rm "$backup/prof.c" "$backup/kwprof.h" "$backup/kw_emu.h"
  fi
  rm "$backup/core.c" "$backup/Makefile"
  rmdir "$backup"
}
trap restore_schedule_build EXIT
python3 - "$core" "$makefile" <<'PY'
from pathlib import Path
import sys
core,makefile=map(Path,sys.argv[1:])
src=core.read_text()
def append(marker,addition,n=1):
    global src
    if src.count(marker)!=n:
        raise ValueError(f'Check scheduler marker {marker}')
    src=src.replace(marker,marker+'\n'+addition)
append('#include "sched.h"',Path('kw-sched.inc').read_text())
append('trace_sched_waking(p);','\t\ttp_event(p, 5);',2)
append('trace_sched_wakeup(p);','\ttp_event(p, 4);')
append('trace_sched_switch(preempt, prev, next, prev_state);',
       '\t\ttp_event(prev, (!task_on_rq_queued(prev) || prev->se.sched_delayed) ? 3 : 2);\n'
       '\t\ttp_event(next, 1);')
core.write_text(src)
m=makefile.read_text()
assert m.count('--export=kw_prof')==1
makefile.write_text(m.replace('--export=kw_prof','--export=kw_prof --export=tp_dispatch'))
PY
if [[ "$cpu" == reasons ]]; then
  # Capture the compiler state in the interrupt, on the same virtual
  # CPU as the stop. Extend only the lab diagnostic record. The SDK
  # gets the stride from the ring header.
  python3 - "$profile" "$records" <<'PY'
from pathlib import Path
import sys
profile,records=map(Path,sys.argv[1:])
def add(p,marker,extension):
    s=p.read_text()
    if s.count(marker)!=1:
        raise ValueError(f'Check profiler site {marker}')
    p.write_text(s.replace(marker,marker+'\n'+extension))
add(records, 'u64 off;\t/* a file id: the file offset of the sample\'s address */','\tu32 detail, detail_tag;')
add(profile, 'u32 kw_debug_last_stop(struct kw_cpu *cpu, u64 *block);','u32 tp_jit_sample(struct kw_cpu *cpu);')
add(profile, 'u8 tick_tier;', '\tu32 tick_detail;')
add(profile, 'p->tick_tier = kw_debug_last_stop(wasm_kw_cpu, &p->tick_block);',
    '\t\tp->tick_detail = tp_jit_sample(wasm_kw_cpu);')
add(profile, 's->tier = tier;', '''	BUILD_BUG_ON(offsetof(struct kw_prof_sample, detail) != 64);
	s->detail = kind == KW_PROF_USER ? this_cpu_ptr(&kw_prof_cpu)->tick_detail : 0;
	s->detail_tag = 0x54504a31;''')
PY
  (cd /reasons && bash kernel/build.sh smp)
else
  bash kernel/build.sh smp
fi
cp "$KW_BUILD/kernel-smp/vmlinux32.wasm" "$output.wasm"
sha256sum "$output.wasm"
if [[ "$cpu" != reasons ]] && cmp -s "$cpu.wasm" "$output.wasm"; then echo 'Missing scheduler instrumentation' >&2; exit 1; fi
