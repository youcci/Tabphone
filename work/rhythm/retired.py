from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-machine/src/board.rs'
s=p.read_text().replace('    pub skipped: AtomicU64,','''    pub skipped: AtomicU64,
    /// Sum of completed parallel slices, without clock scaling or WFI jumps.
    pub parallel_steps: AtomicU64,''').replace('            skipped: AtomicU64::new(0),','''            skipped: AtomicU64::new(0),
            parallel_steps: AtomicU64::new(0),''')
p.write_text(s)
p=src/'vetro-machine/src/machine/parallel.rs'
s=p.read_text().replace('        self.core.run(&board, budget, false)','''        let before = self.core.executed;
        let stop = self.core.run(&board, budget, false);
        board.cores.parallel_steps.fetch_add(self.core.executed - before, Ordering::Relaxed);
        stop''')
s=s.replace('    /// True while the cores run in parallel', '''    /// Actual instructions completed in parallel runs on this board.
    /// Each worker publishes at the end of its run. Unlike the guest
    /// clock, a step on a lone active core counts once, regardless of
    /// the number of sleeping CPUs. Not part of checkpoint state.
    pub fn parallel_steps(&self) -> u64 {
        self.board.cores.parallel_steps.load(Ordering::Relaxed)
    }

    /// True while the cores run in parallel''').replace('            let done = core0.executed - before;','''            let done = core0.executed - before;
            cores.parallel_steps.fetch_add(done, Ordering::Relaxed);''')
s=s.replace('            assert_eq!(clock - start, 2 * 13,','''            assert_eq!(m.parallel_steps(), 13, "{what}: only the active core did work");
            assert_eq!(clock - start, 2 * 13,''')
p.write_text(s)
p=src/'vetro-wasm/src/lib.rs'
s=p.read_text().replace('/// Instructions executed (the guest clock).','''/// Instructions completed by all parallel workers in this session.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vetro_parallel_steps(vm: *const Vm) -> u64 {
    // SAFETY: `vm` comes from `vetro_machine_new`.
    unsafe { &*vm }.m.parallel_steps()
}

/// Guest clock steps, including idle jumps and parallel scaling.''')
p.write_text(s)
p=Path('Vetro/web/node/vetro.mjs')
s=p.read_text().replace('  /** Instructions executed (BigInt). */\n  get steps()', '''  /** Instructions completed by the parallel cores, excluding idle time. */
  get parallelSteps() {
    return this.#x.vetro_parallel_steps(this.#vm);
  }

  /** Guest clock steps, including idle time and parallel scaling (BigInt). */
  get steps()''')
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace('function executed(){return Number(machine.steps)-(machine.perf()?.wfiSteps||0);}', '''// The parallel clock advances faster when some cores sleep. Count the
// instructions actually run, including across worker pause and resume.
let serialSteps;
function executed(){
  if(serialSteps!==undefined)return serialSteps+Number(machine.parallelSteps);
  return Number(machine.steps)-(machine.perf()?.wfiSteps||0);
}''')
s=s.replace('    await machine.startParallel({','    serialSteps??=executed();\n    await machine.startParallel({')
s=s.replace('    lastSteps=executed();\n    log+=', '    if(cpus>1)serialSteps=0;\n    lastSteps=executed();\n    log+=')
a=s.index('    guest(`( remaining=')
b=s.index('    const display=',a)
s=s[:a]+'''    const priorities=[
      '( remaining=36; while [ "$remaining" -gt 0 ] && sleep 5; do remaining=$((remaining-1));',
      `pending=$(ps -eo pid=,ni=,comm= | awk '$1 ~ /^[0-9]+$/ &&`,
      '$3 ~ /^(SpringBoard|backboardd|runningboardd|iconservicesage|lsd|containermanage|cfprefsd|notifyd|logd|launchd)$/',
      '{if ($2==0) print $1; if ($2<0) ready[$3]=1}',
      `END {if (ready["SpringBoard"] && ready["backboardd"]) exit 1}'); ready=$?;`,
      'if [ -n "$pending" ]; then renice -n -5 -p $pending >/dev/null 2>&1; fi;',
      'if [ "$ready" = 1 ]; then break; fi; done; echo "[vm] Startup priority scan finished." ) &'
    ];
    guest(priorities.join(' '));
'''+s[b:]
p.write_text(s)
p=Path('app/check-atomics.mjs')
s=p.read_text().replace('    const bytes=m.readPhys','    const steps=Number(m.parallelSteps);\n    const bytes=m.readPhys').replace('postMessage({result,elapsed,value','postMessage({result,elapsed,steps,value').replace('    assert.equal(data.value,262144);','''    assert.equal(data.value,262144);
    assert.ok(data.steps>=1_000_000&&data.steps<1_001_000,'Parked core counted as work');''')
p.write_text(s)
