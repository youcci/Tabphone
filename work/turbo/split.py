from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'sys.rs'
s=p.read_text()
a=s.index('    /// Context numbers of the jump cache')
b=s.index('    /// Last context number',a)
s=s[:a]+'''    /// One instruction-fetch context per (EL, address half, selected
    /// table base). Data access still checks both tables independently.
    ids: FastMap<(u8, u64), u32>,
    last_ctx: [Option<(u64, u32)>; 4],
'''+s[b:]
s=s.replace('[None; 2]', '[None; 4]')
a=s.index('    /// Context of the jump cache')
b=s.index('        let next = &mut self.next_id',a)
s=s[:a]+'''    /// A valid fetch only depends on the table selected by PC[55].
    /// In particular, changing TTBR0 for a user copy need not evict
    /// kernel jump targets in TTBR1. The dispatcher stays in one half
    /// until resolve returns to the outer loop. Regime changes and TLBIs
    /// still invalidate the corresponding fetches as before.
    #[inline]
    fn ctx(&mut self, fl: u8, pc: u64) -> u32 {
        let h = half(pc);
        let slot = (fl & 1) * 2 + h;
        let base = if h == 0 { self.lo } else { self.hi };
        if let Some((tag, id)) = self.last_ctx[slot as usize]
            && tag == base
        {
            return id << CTX_SHIFT | fl as u32;
        }
        let key = (slot, base);
'''+s[b:]
s=s.replace('self.last_ctx[el as usize] = Some((self.lo, self.hi, id));','self.last_ctx[slot as usize] = Some((base, id));')
s=s.replace('    fl: u8,\n    ram: Option', '    fl: u8,\n    dispatch_half: u8,\n    ram: Option')
s=s.replace('        self.cache.stats.resolves += 1;', '''        // No jump entry for the other half can match this context.
        // Leave PC intact and let run select the proper context before
        // looking up or installing a target there.
        if half(pc) != self.dispatch_half {
            return false;
        }
        self.cache.stats.resolves += 1;''')
s=s.replace('self.cache.ctx(fl)', 'self.cache.ctx(fl, pc)')
s=s.replace('el, fl, ram: self.ram', 'el, fl, dispatch_half: half(*pc), ram: self.ram').replace('            fl: 1,\n            ram: Some','            fl: 1,\n            dispatch_half: 0,\n            ram: Some')
s=s.replace('            self.cache.next_id = 0;', '''            for entry in self.cache.blocks.values_mut() {
                entry.memo = None;
            }
            self.cache.next_id = 0;''')
a=s.index('    fn context_hint_checks_both')
b=s.index('    #[test]',a)
s=s[:a]+'''    fn fetch_context_tracks_only_the_selected_table_and_preserves_flags() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let low = 0x1000;
        let high = 0xffff_0000_0000_1000;
        let user = c.ctx(0, low);
        let kernel = c.ctx(1, high);
        assert_ne!(c.ctx(1, low) >> CTX_SHIFT, user >> CTX_SHIFT);
        assert_ne!(c.ctx(1, low), kernel);
        assert_eq!(c.ctx(2, low), user | 2);
        c.lo = 0x3000;
        assert_ne!(c.ctx(0, low), user);
        assert_eq!(c.ctx(1, high), kernel);
        c.lo = 0;
        c.hi = 0x4000;
        assert_eq!(c.ctx(0, low), user);
        assert_ne!(c.ctx(1, high), kernel);
        c.hi = 0;
        assert_eq!(c.ctx(1, high), kernel);
    }

'''+s[b:]
p.write_text(s)
