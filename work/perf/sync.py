from pathlib import Path
import shutil
f=Path('Vetro/crates/vetro-jit/src/sys.rs')
backup=Path('perf/pre-sync.rs')
if not backup.exists():shutil.copyfile(f,backup)
s=backup.read_text()
a=s.index('    /// Empties TLB group')
b=s.index('    /// After TLBIs by VA',a)
fn=s[a:b].replace('fn flush_group(&mut self, g:', 'fn flush_group(&mut self, m: &mut [u8], g:').replace('self.cache.', 'self.').replace('        let m = self.engine.memory();\n','')
s=s[:a]+'''    fn flush_group(&mut self, g: usize, writes_only: bool) -> u64 {
        self.cache.flush_group(self.engine.memory(), g, writes_only)
    }

'''+s[b:]
a=s.index('    /// The EL0 software TLB groups')
s=s[:a]+fn+'''    // A kernel copy can touch a new user address space before the first
    // return to EL0. On its first permission-checked LDTR or STTR, discard
    // entries for old table bases before allowing any EL0 TLB hits.
    fn sync_user_tables(&mut self, mem: &mut [u8]) {
        for (g, key) in [self.lo, self.hi].into_iter().enumerate() {
            if self.groups[g].key != Some(key) {
                self.stats.flushed_base += self.flush_group(mem, g, false);
                self.groups[g].key = Some(key);
            }
        }
        state::write_u32(mem, self.at, off::UTLB, 1);
    }

'''+s[a:]
s=s.replace('''        // Checked with the permissions of EL0: an entry of the EL0 tables,
        // if they belong to the current table bases (ADR 0041).
        let w = if !unpriv {''','''        if unpriv && !self.cache.utlb_ok() {
            self.cache.sync_user_tables(mem);
        }
        let w = if !unpriv {''')
s=s.replace('''                } else if self.cache.utlb_ok() {
                    self.fill(mem, va, pa, true, aligned, 0);''','''                } else {
                    if !self.cache.utlb_ok() {
                        self.cache.sync_user_tables(mem);
                    }
                    self.fill(mem, va, pa, true, aligned, 0);''')
s=s.replace('''        let w = if !unpriv {
            let w = self.why(mem, va, pa, false, aligned, self.el);
            self.fill(mem, va, pa, false, aligned, self.el);
            w
        } else if self.cache.utlb_ok() {
            let w = self.why(mem, va, pa, false, aligned, 0);
            self.fill(mem, va, pa, false, aligned, 0);
            w
        } else {
            Why::Unpriv
        };''','''        let el = if unpriv { 0 } else { self.el };
        let w = self.why(mem, va, pa, false, aligned, el);
        self.fill(mem, va, pa, false, aligned, el);''')
a=s.index('    #[test]\n    fn jump_range_index')
s=s[:a]+'''    #[test]
    fn first_kernel_copy_switches_user_tables_and_drops_stale_mappings() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let mut m = vec![0u8; c.at + area::SIZE as usize];
        c.lo = 1;
        c.hi = 2;
        c.sync_user_tables(&mut m);
        assert!(c.utlb_ok());
        let addr = |el, write| 16 + area::tlb(el, write) as usize;
        for g in 0..4 {
            for write in [false, true] {
                let e = addr(g / 2, write) + 16 * (g as usize % 2);
                let tag: u64 = if g % 2 == 0 { 0x400000 } else { 0xff80_0000_0040_1000 };
                m[e..e + 8].copy_from_slice(&tag.to_le_bytes());
                c.groups[g as usize].note(e as u32, (e - c.at - area::TLB as usize) / 16);
            }
        }
        c.lo = 3;
        assert!(!c.utlb_ok());
        c.sync_user_tables(&mut m);
        assert!(c.utlb_ok());
        for write in [false, true] {
            assert_eq!(state::read_u64(&m, addr(0, write), 0), area::TLB_INVALID);
            assert_eq!(state::read_u64(&m, addr(0, write) + 16, 0), 0xff80_0000_0040_1000);
            assert_eq!(state::read_u64(&m, addr(1, write), 0), 0x400000);
        }
        c.hi = 4;
        c.sync_user_tables(&mut m);
        for write in [false, true] {
            assert_eq!(state::read_u64(&m, addr(0, write) + 16, 0), area::TLB_INVALID);
            assert_eq!(state::read_u64(&m, addr(1, write) + 16, 0), 0xff80_0000_0040_1000);
        }
    }

'''+s[a:]
f.write_text(s)
