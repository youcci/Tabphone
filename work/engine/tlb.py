from pathlib import Path
src=Path('engine/base/tlb.rs').read_text()
s=src.replace('    entries: Vec<Option<TlbEntry>>,','''    entries: Vec<Option<TlbEntry>>,
    // A block translation can occupy many slots. Track the exceptional
    // slots so a TLBI by VA need not scan all 512 ordinary page entries.
    wide: [u64; ENTRIES / 64],''').replace('Tlb { entries: vec!', 'Tlb { wide: [0; ENTRIES / 64], entries: vec!')
s=s.replace('''        self.entries[s] = Some(e);
        self.gens[s] += 1;''','''        self.install(s, e);
        self.gens[s] += 1;
    }

    fn install(&mut self, slot: usize, e: TlbEntry) {
        let bit = 1u64 << (slot % 64);
        let word = &mut self.wide[slot / 64];
        // Conservatively include any unusual slot read from a snapshot.
        if e.size > 4096 || Self::slot(e.va_base) != slot {
            *word |= bit;
        } else {
            *word &= !bit;
        }
        self.entries[slot] = Some(e);
    }

    fn invalidate_address(&mut self, key: u64, asid: Option<u16>) {
        let direct = Self::slot(key);
        for i in 0..self.wide.len() {
            let mut candidates = self.wide[i];
            if i == direct / 64 {
                candidates |= 1u64 << (direct % 64);
            }
            while candidates != 0 {
                let b = candidates.trailing_zeros() as usize;
                candidates &= candidates - 1;
                let slot = 64 * i + b;
                if self.entries[slot].is_some_and(|e|
                    e.contains(key) && (e.global || asid.is_none_or(|a| a == e.asid))
                ) {
                    self.entries[slot] = None;
                    self.wide[i] &= !(1u64 << b);
                    self.gens[slot] += 1;
                }
            }
        }''')
s=s.replace('for (slot, g) in self.entries.iter_mut().zip(self.gens.iter_mut()) {','for (i, (slot, g)) in self.entries.iter_mut().zip(self.gens.iter_mut()).enumerate() {').replace('                *slot = None;', '                *slot = None;\n                self.wide[i / 64] &= !(1u64 << (i % 64));')
s=s.replace('self.entries.fill(None);','self.entries.fill(None);\n        self.wide.fill(0);').replace('            self.entries[slot] = Some(e);','            self.install(slot,e);')
s=s.replace('self.remove_if(|e| e.contains(key) && (e.global || e.asid == asid));','self.invalidate_address(key, Some(asid));').replace('self.remove_if(|e| e.contains(key));','self.invalidate_address(key, None);')
assert s.count('self.install(')==2
Path('Vetro/crates/vetro-mmu/src/tlb.rs').write_text(s)
