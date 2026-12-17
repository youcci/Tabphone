### Compiling additional blocks in the same JIT region

The `near` experiment uses the `fold` kernel as the control. During the original 4 KiB instruction-page search, the JIT also records up to four candidates that have accumulated at least 1/64 of the current threshold and less than the normal 1/4 threshold. Each candidate must pass the existing execution-page and code checks. The JIT adds them in order of decreasing instruction count after the original region and branch-target search. It adds at most 64 instructions in total and skips individual blocks over 32 instructions. The experiment leaves self-loops, small compilation thresholds below 65,536, entry validation and budget accounting unchanged.

Build with the same pinned checkout and toolchain described above. The harness runs in Chromium without phone images. Use a fresh output directory for each comparison. The first eight programs exercise the standard workloads and comparison loop. The other two call one popular routine and four less frequently used routines on each of 24 pages. One keeps using all routines. The other stops calling the less popular ones after the first 8,192 iterations of each 49,152-iteration page loop. The build separately verifies the expected checksums on ARM64 Linux.

```sh
KW_HARNESS=1 KW_NEAR=1 KW_SCHED=1 bash kw-rebuild.sh
node --test check-near.mjs check-schedule.mjs
node check-interpreter.mjs tmp/harness-fold tmp/harness-near tmp/near-jit.json --compare --jit --regions
node check-interpreter.mjs tmp/harness-near tmp/harness-fold tmp/near-jit-reverse.json --compare --jit --regions
node report-interpreter.mjs tmp/near-jit.json tmp/near-jit-reverse.json
```

The `--regions` comparison requires matching workload files, outputs and guest instruction counts. Module counts and sizes can differ by design and the report gives their medians in both engines. In ordinary mode the reporter still rejects any change in module count or size.

For a full-system profile, retain the exports and private UI map from “Scheduling and instruction counts on the guest”. Run one VM at a time. Both tracing builds are private and require a timeline. The JIT report matches the scheduler's gesture windows to complete guest sampling intervals. The global module and compile time counters cover all workers. The ARM64 throughput and execution tiers cover the SpringBoard leader. Time samples and retired instruction counts have different denominators.

```sh
for engine in near-sched sched
do
  capture="tmp/profile-$engine"
  LAB_ENGINE="$engine" LAB_CAPTURES="$capture" LAB_ACTIVITY=1 LAB_LEADERS=1 LAB_LIBRARIES=1 LAB_START_WATCH=0 \
    node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report-near.mjs "$capture"
  node report-schedule.mjs "$capture"
  node report-motion.mjs "$capture"
done
```

For separate runs without the diagnostic kernel or sampling, use `LAB_ENGINE=near` and `LAB_ENGINE=fold` with the full-system commands from the register-pair comparison above. Use new capture directories.

