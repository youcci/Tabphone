from pathlib import Path
src=Path('Vetro/crates')
s=Path('hinge/tlb.rs').read_text().replace('Possibly any entry (VMALLE1, ASIDE1, restore).','Possibly any entry (VMALLE1, restore).').replace('    All,\n    /// The entries containing','    All,\n    /// Non-global mappings of one address space (ASIDE1, ASIDE1IS).\n    Asid(u16),\n    /// The entries containing').replace('            _ => Inval::All,','            Aside1 | Aside1is => Inval::Asid(tlbi_asid(xt)),\n            Vmalle1 | Vmalle1is => Inval::All,')
(src/'vetro-mmu/src/tlb.rs').write_text(s)
s=Path('hinge/mmu-tests.rs').read_text().replace('by-VA TLBIs\n/// give their page, the others `All`; beyond the log, `None`.','page and ASID\n/// invalidations carry their operand. A lost history requires a full flush.').replace('Inval::All, Inval::Va(0x7f_0000_2000)', 'Inval::Asid(7), Inval::Va(0x7f_0000_2000)').replace('    for _ in 0..100 {\n        t.flush_all();','''    let after = t.flushes();
    t.tlbi(TlbiOp::Aside1is, tlbi_xt(0, 0xabcd));
    t.flush_all();
    let got: Vec<_> = t.invalidations_since(after).unwrap().collect();
    assert_eq!(got, [Inval::Asid(0xabcd), Inval::All]);
    for _ in 0..100 {
        t.flush_all();''')
(src/'vetro-mmu/src/tests.rs').write_text(s)
s=Path('hinge/sys.rs').read_text().replace('use vetro_mmu::{BusError, Inval, Mmu, MmuBus,','use vetro_mmu::{BusError, Inval, Mmu, MmuBus, MmuRegs,')
s=s.replace('    /// One instruction-fetch context per (EL, address half, selected\n    /// table base). Data access still checks both tables independently.', '''    /// Instruction-fetch contexts use the selected root, address half
    /// and EL. Lower addresses also include the active ASID, so ASIDE1
    /// can retire just the matching lower contexts. Upper contexts are
    /// shared and must be retired on every ASIDE1.
    fetch_asid: u16,''').replace('            ids: FastMap::default(),','            fetch_asid: 0,\n            ids: FastMap::default(),')
s=s.replace('    /// A valid fetch only depends on the table selected by PC[55].','''    // Keep ASID selection and width identical to the architectural MMU.
    // TCR.A1 can select TTBR1 even when an instruction uses TTBR0.
    fn select_asid(&mut self, r: &TranslationRegs) {
        self.fetch_asid = MmuRegs {
            tcr: r.tcr, ttbr0: r.ttbr0, ttbr1: r.ttbr1, ..MmuRegs::default()
        }.asid();
    }

    fn invalidate_asids(&mut self, asids: &[u16]) {
        // IDs are never reassigned before new_epoch clears all the tags.
        // Old jump targets, fetch memos and interpreter hints therefore
        // become unreachable without a scan of all compiled regions.
        self.last_ctx.fill(None);
        self.ids.retain(|&(slot, tag), _| slot & 1 == 0 && !asids.contains(&((tag >> 48) as u16)));
    }

    /// The table for instruction fetches is selected by PC[55].''').replace('        let base = if h == 0 { self.lo } else { self.hi };','        let base = if h == 0 { self.lo | (self.fetch_asid as u64) << 48 } else { self.hi };')
s=s.replace('        let (lo, hi) = (r.ttbr0 & !TTBR_ASID, r.ttbr1 & !TTBR_ASID);','        self.cache.select_asid(r);\n        let (lo, hi) = (r.ttbr0 & !TTBR_ASID, r.ttbr1 & !TTBR_ASID);')
s=s.replace('            // Only TLBIs by VA: what they may have changed is within the\n            // largest block around each address (1 GiB with 4 KiB granules).','''            // Only complete logs of known page and ASID operations are
            // eligible. A global invalidation or a lost record retires all
            // contexts and software TLB banks below.''')
s=s.replace('            let mut pages = Vec::new();\n            if granule_4k', '''            let mut pages = Vec::new();
            let mut asids = Vec::new();
            if granule_4k
                && self.cache.next_id < (1 << (32 - CTX_SHIFT)) - 1024''')
s=s.replace('                    Inval::All => false,','''                    Inval::Asid(asid) => {
                        asids.push(if r.tcr & tcr::AS == 0 { asid & 0xff } else { asid });
                        true
                    }
                    Inval::All => false,''')
s=s.replace('''                && let Some(page) = first
            {
                if pages.is_empty() {
                    self.invalidate_pages(&[page]);
                } else {
                    pages.push(page);
                    pages.sort_unstable();
                    pages.dedup();
                    self.invalidate_pages(&pages);
                }
                self.cache.stats.tlbi_partial += 1;''','''            {
                if !asids.is_empty() {
                    self.cache.invalidate_asids(&asids);
                    // Data banks can have served several ASIDs and retain
                    // the original full invalidation for ASIDE1.
                    self.flush_tlb(false);
                }
                if let Some(page) = first {
                    if pages.is_empty() {
                        self.invalidate_pages(&[page]);
                    } else {
                        pages.push(page);
                        pages.sort_unstable();
                        pages.dedup();
                        self.invalidate_pages(&pages);
                    }
                }
                self.cache.stats.tlbi_partial += 1;''').replace('TlbIs by VA handled','TlbIs by VA or ASID handled').replace('TLBIs by VA handled','TLBIs by VA or ASID handled')
s=s.replace('    #[test]\n    fn jump_pair_checks_full_context_even_when_tags_hash_together()', '''    #[test]
    fn asid_retirement_separates_fetches_even_at_one_root() {
        let mut c: Cache<()> = Cache::new(1, 0);
        let mut mem = vec![0; area::SIZE as usize];
        let mut r = translation_regs(&Cpu::new());
        let pc = 0x1820;
        let high = 0xffff_0000_0000_1820;
        r.tcr = tcr::AS;
        r.ttbr0 = 0x1234_0000_0000_1000;
        r.ttbr1 = 0x5634_0000_0000_2000;
        c.lo = r.ttbr0 & !TTBR_ASID;
        c.hi = r.ttbr1 & !TTBR_ASID;
        c.select_asid(&r);
        assert_eq!(c.fetch_asid, 0x1234);
        let a = c.ctx(0, pc);
        let privileged = c.ctx(1, pc);
        let upper = c.ctx(1, high);
        c.install_jc(&mut mem,pc,a,4);
        r.tcr |= tcr::A1;
        c.select_asid(&r);
        assert_eq!(c.fetch_asid, 0x5634);
        let b = c.ctx(0, pc);
        assert_ne!(a,b);
        assert_eq!(c.ctx(1, high),upper);
        c.install_jc(&mut mem,pc,b,8);
        c.invalidate_asids(&[7,0x1234]);
        assert_eq!(c.ctx(0, pc),b);
        assert_eq!(c.probe_jc(&mem,pc,b),Some(8));
        assert_ne!(c.ctx(1, high),upper);
        r.tcr &= !tcr::A1;
        c.select_asid(&r);
        let new = c.ctx(0,pc);
        assert_ne!(new,a);
        assert_ne!(c.ctx(1,pc), privileged);
        assert_eq!(c.probe_jc(&mem,pc,new),None);
        c.invalidate_asids(&[0x1234]);
        assert_ne!(c.ctx(0,pc),new);
        r.tcr &= !tcr::AS;
        c.select_asid(&r);
        assert_eq!(c.fetch_asid,0x34);
    }

    #[test]
    fn jump_pair_checks_full_context_even_when_tags_hash_together()''')
(src/'vetro-jit/src/sys.rs').write_text(s)
