from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'translate.rs'
s=p.read_text()
Path('next/translate.v2').write_text(s)
s=s.replace('pub const SIZE_UNPRIV: u32 = 0x100;', '''pub const SIZE_UNPRIV: u32 = 0x100;

/// System mode only. Ask env.ld to prepare a RAM page for an atomic
/// operation, without performing the operation or writing guest data.
pub const SIZE_RMW: u32 = 0x200;''')
s=s.replace('''    // Inline scalar LSE atomics only on shared RAM. Missing, unaligned,
    // device and watched pages exit before the operation and retry in the
    // interpreter. Wasm SC covers both acquire and release variants.''','''    // A cold atomic-only page would otherwise miss forever. On a miss
    // prepare both translations. The address of the slot in t32(2) stays
    // live across the call. A rejected probe exits without doing the RMW.
    fn refill_atomic(&mut self, total: u32) {
        self.f.op(op::I32_EQZ).if_(BLOCK_EMPTY);
        self.f.local_get(L_STATE).local_get(t64(4)).i32_const((SIZE_RMW | total) as i32);
        self.slow_args();
        self.call_rt(F_LD_SLOW);
        self.f.if_(BLOCK_EMPTY);
        self.exit_fault_saved();
        self.f.end().op(op::DROP); // Never use the probe as the atomic load.
        self.f.end();
    }

    // Inline scalar LSE atomics only on shared RAM. Wasm SC covers both
    // acquire and release variants.''')
s=s.replace('''        self.tlb_hit(t64(4), total, write);
        self.f.op(op::I32_AND).op(op::I32_EQZ).if_(BLOCK_EMPTY);
        self.exit_fault();
        self.f.end();''','''        self.tlb_hit(t64(4), total, write);
        self.f.op(op::I32_AND);
        self.refill_atomic(total);''')
s=s.replace('''        self.tlb_hit(t64(4), total, tlb);
        self.f.op(op::I32_EQZ).if_(BLOCK_EMPTY);
        self.exit_fault();
        self.f.end();''','''        self.tlb_hit(t64(4), total, tlb);
        self.refill_atomic(total);''')
s=s.replace('on\n    /// the software TLB\'s write entry for the page; without the entry the','on\n    /// the software TLB\'s write entry. If a refill is impossible the')
assert s.count('self.refill_atomic(total);')==2
p.write_text(s)
p=src/'sys.rs'
s=p.read_text()
Path('next/sys.v2').write_text(s)
start=s.index('    fn fill(&mut self, mem:')
end=s.index('impl<M> Host for SysHost',start)
section=s[start:end].replace('el: u8) {','el: u8) -> bool {').replace('return };','return false };').replace('return;','return false;')
section=section.replace('        self.cache.stats.tlb_fills += 1;','''        self.cache.stats.tlb_fills += 1;
        true
    }

    /// Check both permissions and alignment before giving Wasm a write
    /// translation. ram_read services lazy RAM and never reads a device.
    /// No write, reservation change or compare occurs until the generated
    /// atomic instruction runs. The interpreter retains all fault paths.
    fn prepare_atomic(&mut self, mem: &mut [u8], va: u64, n: u32) -> Result<u64, ()> {
        if self.ram.is_none() || !matches!(n, 1 | 2 | 4 | 8) || va & (n as u64 - 1) != 0 {
            return Err(());
        }
        let (pa, true) = self.translate(va, n, Access::Read).map_err(|_| ())? else { return Err(()) };
        let (dst, true) = self.translate(va, n, Access::Write).map_err(|_| ())? else { return Err(()) };
        if pa != dst || !self.phys.ram_read(pa, &mut [0; 8][..n as usize]) {
            return Err(());
        }
        if !self.fill(mem, va, pa, false, true, self.el) || !self.fill(mem, va, pa, true, true, self.el) {
            return Err(());
        }
        Ok(0)''')
s=s[:start]+section+s[end:]
s=s.replace('        self.cache.stats.host_lds += 1;', '''        self.cache.stats.host_lds += 1;
        if size & translate::SIZE_RMW != 0 {
            return self.prepare_atomic(mem, va, size & !translate::SIZE_RMW);
        }''')
p.write_text(s)
