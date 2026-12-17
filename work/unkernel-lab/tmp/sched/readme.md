### Scheduling and instruction counts on the guest

Use a fresh shell in the lab. Build the foreground scalar guest as above. The following build adds a separate kernel called `sched` to the comparison. The `stack` experiment is independent and can be omitted by leaving out `KW_STACK=1`. The two options share the same source pin and compiler settings.

```sh
KW_SCHED=1 KW_STACK=1 KW_HARNESS=1 bash kw-rebuild.sh
node --test check-schedule.mjs
mkdir -p tmp
python3 stage-map.py ../inputs/data.img --ui >tmp/ios-stages.json
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1 LAB_CPUS=16 LAB_FAST=1
export LAB_JIT_BUDGET=262144 LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_POOL=1 LAB_REFRESH_HZ=60
export LAB_SHARE=1 LAB_MODULE_KIB=1024 LAB_SCALAR=1 LAB_WORDS=1 LAB_BATCH=1
export LAB_TELEMETRY=1 LAB_TIMELINE=1 LAB_SCANOUT=1 LAB_RECOVER=0
export LAB_FOREGROUND=1 LAB_STAMPS=1 LAB_CATCHUP=1 LAB_PANEL_MS=115000 BOOT_MS=550000
LAB_ENGINE=sched LAB_ACTIVITY=1 LAB_LIBRARIES=1 LAB_LEADERS=1 LAB_START_WATCH=0 \
  LAB_CAPTURES=tmp/scheduled node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report-schedule.mjs tmp/scheduled
node report-leaders.mjs tmp/scheduled
node report-motion.mjs tmp/scheduled
```

For scheduler measurements alone, omit the private stage map, activity, library and leader switches and the leader report. The SDK worker reads an optional 32,768-record ring using atomic publication counters. Linux records only switch and wake events for the leaders of SpringBoard, backboardd, MobileTimer, Preferences and iconservicesagent. The worker replaces task IDs with local aliases. Keep the trace and the map private. This kernel requires a local timeline and cannot be exported with `site.mjs`.

The scheduler report separates running, ready to run, asleep and unknown time. The running interval can include browser stalls, Linux kernel execution and WebAssembly compilation. The instruction counter advances only for retired guest ARM64 instructions. Only a matched switch-in and switch-out on the same virtual CPU can contribute a count. The throughput denominator uses the corresponding complete slices, in milliseconds. If a gesture clips a slice, the report lists its entire instruction count separately. Sleep groups use the Linux system call at the switch and the observed context requesting wakeup. They cannot identify the original reason the app waited. Clock reversals up to 1 ms are clamped per task and reported. The report rejects larger reversals, gaps in record numbers, overlapping leaders, changed clocks, restarts and incomplete windows.

### Grouping adjacent ARM64 register pairs

`KW_STACK=1` builds an interpreter variant on top of `fold`. It tags runs of two to eight adjacent non-writeback LDP or STP instructions with 64-bit elements and a common base register. Ascending and descending offsets are supported. Loads that change the base end a group. All instruction slots and branch targets remain available to JIT code. The interpreter checks the data translation for the entire range before doing any work. A cache miss, a page boundary or a store into a tracked code page falls back to the original path. The fast path keeps guest memory order.

After the build above, compare the two CPUs without scheduling instrumentation. Run these commands sequentially on an idle host. Each pair uses the same guest ELF, checks the output and counts guest instructions. The JIT comparison also requires equal generated module counts and sizes.

```sh
for mode in decoded jit
do
  flag=
  if test "$mode" = jit; then flag=--jit; fi
  node check-interpreter.mjs tmp/harness-fold tmp/harness-stack tmp/stack-"$mode".json --compare $flag
  node check-interpreter.mjs tmp/harness-stack tmp/harness-fold tmp/stack-"$mode"-reverse.json --compare $flag
  node report-interpreter.mjs tmp/stack-"$mode".json tmp/stack-"$mode"-reverse.json
done
```

To run the phone, keep the exported variables from the scheduling test. Use a fresh directory for each capture. Both engines use a compilation threshold of 262,144 instructions.

```sh
for engine in stack fold
do
  LAB_ENGINE="$engine" LAB_CAPTURES=tmp/"$engine"-pairs node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report.mjs tmp/"$engine"-pairs
  node report-motion.mjs tmp/"$engine"-pairs
done
```

