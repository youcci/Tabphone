from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/translate.rs')
s=Path('chron/trim.rs').read_text()
s=s.replace('''    // Save registers confined to a single non-looping block only
    // along the paths that actually touch them. Chained parameters
    // may be newer than their memory slots and always stay in locals.
    let placed = t.block_regs.local & !carried;''','''    // Keep chained parameters in locals: they may be newer than
    // their memory slots. Place sparse accesses inside the body.
    let placed = t.block_regs.placed(t.written) & !carried;''')
s=s.replace('''/// just one block outside a loop need not travel through the shared entry
/// and exit.''','''/// one or two blocks outside a loop need not travel through the shared
/// entry and exit.''')
s=s.replace('''    local: u64,
    valid: u32,''','''    local: u64,
    repeated: u64,
    valid: u32,''').replace('''            local: 0,
            valid: 0,''','''            local: 0,
            repeated: 0,
            valid: 0,''')
s=s.replace('''                self.local |= u64::from(bit);
            } else {
                self.local &= !u64::from(bit);
            }''','''                self.local |= u64::from(bit);
            } else if self.repeated & u64::from(bit) == 0 {
                self.repeated |= u64::from(bit);
            } else {
                self.local &= !u64::from(bit);
            }''')
i=s.index('    fn append(&self, out: &mut Func, body:')
s=s[:i]+'''    // Two non-looping blocks can each do one load or store instead
    // of always loading at entry and spilling on exit. Count only live
    // edits after redundant stores have been removed. Read-only pairs
    // keep the shared load, as do denser or loop-carried accesses.
    fn placed(&self, written: u64) -> u64 {
        let single = self.local & !self.repeated;
        let mut pairs = self.local & self.repeated & written;
        if pairs != 0 {
            let mut visits = [0u16; 32];
            for &(_, reg, _) in self.edits.iter().flatten() {
                let n = &mut visits[reg as usize];
                *n += 1;
                if *n > 2 {
                    pairs &= !(1 << reg);
                }
            }
        }
        single | pairs
    }

''' +s[i:]
src.write_text(s)
