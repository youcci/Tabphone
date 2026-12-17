from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-jit/src/sys.rs';s=p.read_text()
s=s.replace('pub trait SysPhys: PhysMemory {','''pub trait SysPhys: PhysMemory {
    /// After unmasking interrupts, may we continue the current JIT run
    /// without resynchronizing devices? Default to the full machine check.
    fn interrupts_quiet(&self, _clock_div: u64, _budget: u64) -> bool {
        false
    }''')
needle='''                    Flow::Regime
                } else {
                    Flow::End(Next::Jit)'''
assert s.count(needle)==1
s=s.replace(needle,'''                    Flow::Regime
                } else if self.parallel && cpu.sys.serror_pending.is_none()
                    && let Some(c) = time
                    && c.shared != 0
                    && phys.interrupts_quiet(c.div, done.saturating_add(state::read_u64(m, at, off::LIMIT)))
                {
                    // Preserve the live register file and remaining budget.
                    // The dispatch loop still checks abort before re-entry.
                    Flow::Go
                } else {
                    Flow::End(Next::Jit)''')
p.write_text(s)
p=src/'vetro-machine/src/machine.rs';s=p.read_text().replace('fn steps_for(c: u64) -> u64 {','pub(crate) fn steps_for(c: u64) -> u64 {')
s=s.replace('pub use parallel::Core;', 'pub use parallel::Core;\npub(crate) use parallel::LAZY_FLUSH;')
p.write_text(s)
p=src/'vetro-machine/src/machine/parallel.rs';s=p.read_text().replace('const LAZY_FLUSH: u64','pub(crate) const LAZY_FLUSH: u64');p.write_text(s)
p=src/'vetro-machine/src/board.rs';s=p.read_text()
s=s.replace("impl SysPhys for Phys<'_> {","""impl SysPhys for Phys<'_> {
    fn interrupts_quiet(&self, clock_div: u64, budget: u64) -> bool {
        let cores=&self.cell.cores;
        let slot=&cores.slots[self.core];
        if !self.parallel() || self.mmio || !self.waits.is_empty()
            || cores.cached_irq(self.core)!=Some(false) || slot.kick_seen() || slot.has_requests()
            || slot.abort.load(Ordering::SeqCst) || cores.stop.load(Ordering::SeqCst)
            || cores.halt.load(Ordering::SeqCst)!=0 {
            return false;
        }
        let deadline=slot.deadline.load(Ordering::SeqCst);
        if deadline==u64::MAX{return true;}
        // Conservative bound including steps deferred at JIT entry,
        // assuming every other core sleeps. Recounting steps already
        // published by counter reads can only cause an earlier exit.
        let end=budget.saturating_add(crate::machine::LAZY_FLUSH)
            .saturating_mul(cores.slots.len() as u64)
            .saturating_add(cores.clock.load(Ordering::SeqCst));
        end < crate::machine::steps_for(deadline).saturating_mul(clock_div)
    }
""")
s=s.replace('    fn board_with_vtimer_enabled()', '''    #[test]
    fn fast_unmask_checks_interrupts_and_deadlines() {
        let cell=BoardCell::new(Board::new(1 << 20,0));
        let cores=&cell.cores;
        let slot=&cores.slots[0];
        let mut waits=Vec::new();
        let phys=Phys::single(&cell,0,&mut waits);
        slot.irq.store(IRQ_LOW,Ordering::SeqCst);
        assert!(!phys.interrupts_quiet(4,100));
        cores.parallel.store(true,Ordering::SeqCst);
        assert!(phys.interrupts_quiet(4,100));
        slot.irq.store(IRQ_HIGH,Ordering::SeqCst);
        assert!(!phys.interrupts_quiet(4,100));
        slot.irq.store(IRQ_LOW,Ordering::SeqCst);
        slot.deadline.store(5000,Ordering::SeqCst);
        assert!(phys.interrupts_quiet(4,100));
        assert!(!phys.interrupts_quiet(4,u64::MAX));
        cores.clock.store(31999,Ordering::SeqCst);
        assert!(!phys.interrupts_quiet(4,100));
        slot.deadline.store(u64::MAX,Ordering::SeqCst);
        cores.kick(0);
        assert!(!phys.interrupts_quiet(4,100));
    }

    fn board_with_vtimer_enabled()''')
p.write_text(s)
