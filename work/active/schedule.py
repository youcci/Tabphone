from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/machine/parallel.rs')
s=Path('active/base/parallel.rs').read_text()
a=s.index('    /// Instructions the JIT may run now')
b=s.index('    /// Reuse a translation',a)
s=s[:a]+'''    /// One clock sample per instruction boundary. Compare in shared
    /// steps, avoiding conversion to CNTPCT and back. A disabled timer
    /// needs no load from the clock line shared by the cores.
    #[inline]
    fn until_timer(&self, cores: &Cores) -> u64 {
        let Some(deadline) = self.deadline(cores) else {
            return u64::MAX;
        };
        let at = steps_for(deadline).saturating_mul(self.n);
        at.saturating_sub(cores.clock.load(Ordering::SeqCst) + self.pending)
    }

    /// Check the exceptions that must be taken before a translated block
    /// or a cold plain instruction. The deadline was checked separately.
    #[inline]
    fn plain_allowed(&self, cell: &BoardCell) -> bool {
        let s = &self.cpu.sys;
        !s.il && self.cpu.pc & 3 == 0
            && (s.daif & 1 << 7 != 0 || !self.irq(cell))
            && (s.daif & 1 << 8 != 0 || s.serror_pending.is_none())
    }

    /// The exact per-core share matters only near a deadline. Saturate
    /// the conservative bound for an extremely distant deadline.
    #[inline]
    fn jit_budget(&self, cores: &Cores, left: u64, distance: u64) -> u64 {
        if distance >= left.saturating_mul(cores.slots.len() as u64) {
            left
        } else {
            left.min(core_steps(cores, distance))
        }
    }

'''+s[b:]
a=s.index('            let now = self.counter(cores.clock.load')
b=s.index('                let jit = self.jit.as_mut()',a)
s=s[:a]+'''            // The previous interpreter step may have reached LAZY_FLUSH.
            // Account for its share before checking the local timer.
            self.flush_due(cores);
            let mut distance = self.until_timer(cores);
            if distance == 0 {
                self.sync(cell);
                distance = self.until_timer(cores);
            }
            if self.interp == Next::Jit
                && self.jit.is_some()
                && distance != 0
                && self.plain_allowed(cell)
            {
                let limit = self.jit_budget(cores, left - done, distance);
                // Usually the abort flag is already clear. A kick arriving
                // after this load must still interrupt this run.
                if slot.abort.load(Ordering::SeqCst) {
                    slot.abort.store(false, Ordering::SeqCst);
                }
'''+s[b:]
s=s.replace('''                if r.steps > 0 {
                    continue;
                }''','''                if r.steps > 0 {
                    continue;
                }
                // A zero-step lookup may have compiled a batch while the
                // other cores kept running. Recheck before a plain step.
                if self.interp == Next::Cold {
                    distance = self.until_timer(cores);
                }''')
s=s.replace('            self.flush_due(cores);\n            let old_pc = self.cpu.pc;', '            let old_pc = self.cpu.pc;')
s=s.replace('                && self.jit_budget(cell, 1).is_some()', '                && distance != 0\n                && self.plain_allowed(cell)')
s=s.replace('core0.jit_budget(&board, 1000)', 'core0.jit_budget(cores, 1000, core0.until_timer(cores))').replace('Some(Some(1000)), "the whole budget', 'Some(1000), "the whole budget')
src.write_text(s)
