from pathlib import Path
src=Path('Vetro/crates')
s=Path('active/base/tlb.rs').read_text()
a=s.index('    pub(crate) fn insert(')
s=s[:a]+'''    /// Block size of the entry covering `va` in its direct slot, if any.
    /// Used immediately after a successful translation to track the reach
    /// of TLBI in secondary caches. This is not a permission check.
    #[inline]
    pub fn cached_block_size(&self, va: u64) -> Option<u64> {
        let key = va & VA_MASK;
        self.entries[Self::slot(key)].as_ref().filter(|e| e.contains(key)).map(|e| e.size)
    }

'''+s[a:]
(src/'vetro-mmu/src/tlb.rs').write_text(s)
s=Path('active/cold.rs').read_text()
s=s.replace('/// Buckets of software TLB slots by their virtual 1 GiB range.', '''/// Index software TLB slots by the guest mapping that supplied them.
/// A TLBI inside a large block must evict every cached slice of the block.
/// A TLBI on one 4 KiB mapping may leave the adjacent mappings alone.''')
s=s.replace('struct DataIndex {\n    links: Box<[Link]>,','''struct DataIndex {
    links: Box<[Link]>,
    shifts: Box<[u8]>,''')
a=s.index('    const HEADS: usize = 512;'); b=s.index('    fn unlink(',a)
s=s[:a]+'''    const HEADS: usize = 1 << 14;
    const PAGE: u64 = ((1 << 56) - 1) & !4095;
    fn new() -> Self {
        const {
            assert!(Self::SLOTS + Self::HEADS <= u16::MAX as usize);
        }
        Self {
            links: vec![Link::default(); 1 + Self::SLOTS + Self::HEADS].into_boxed_slice(),
            shifts: vec![0; Self::SLOTS].into_boxed_slice(),
        }
    }
    #[inline]
    fn head(va: u64, shift: u8) -> usize {
        let v = (va & Self::PAGE) >> shift;
        1 + Self::SLOTS + (v.wrapping_mul(0x9e3779b97f4a7c15) >> (64-Self::HEADS.trailing_zeros())) as usize
    }
'''+s[b:]
s=s.replace('fn insert(&mut self, va: u64, i: usize) {','fn insert(&mut self, va: u64, i: usize, shift: u8) {').replace('let h = Self::head(va);','self.shifts[i]=shift;\n        let h = Self::head(va, shift);')
a=s.index('        range: u64,', s.index('impl DataIndex'))
b=s.index('\n    }\n}',a)
s=s[:a]+'''        va: u64,
        m: &mut [u8],
        base: usize,
        victims: &mut [u64],
        stats: &mut SysJitStats,
    ) {
        // A 4 KiB granule permits 4 KiB pages, 2 MiB and 1 GiB blocks.
        // Match VA[55:shift] across ASIDs, ignoring any top byte tag.
        for shift in [12, 21, 30] {
            let mut n = self.links[Self::head(va, shift)].next as usize;
            while n != 0 {
                let i = n - 1;
                let next = self.links[n].next as usize;
                stats.tlb_scanned += 1;
                let tag = state::read_u64(m, base + i * 16, 0);
                if tag == area::TLB_INVALID {
                    self.unlink(n);
                } else if self.shifts[i] == shift && ((tag ^ va) & Self::PAGE) >> shift == 0 {
                    victims[i] = tag;
                    state::write_u64(m, base + i * 16, 0, area::TLB_INVALID);
                    stats.flushed_entries += 1;
                    self.unlink(n);
                }
                n = next;
            }
        }'''+s[b:]
a=s.index('        let tables = [Some(area::tlb(el, write))')
s=s[:a]+'''        // A successful translated access has just populated (or hit)
        // the MMU slot for this VA. The recent cache checks its generation.
        // For an unknown size use the conservative full 1 GiB range.
        let shift = if self.regs.sctlr & sctlr::M == 0 {
            12
        } else {
            match self.mmu.tlb().cached_block_size(va) {
                Some(4096) => 12,
                Some(0x20_0000) => 21,
                _ => 30,
            }
        };
'''+s[a:]
s=s.replace('self.cache.data_index.insert(old, (e2 - at - area::TLB as usize) / 16);','''let old_shift = self.cache.data_index.shifts[(e - at - area::TLB as usize) / 16];
                    self.cache.data_index.insert(old, (e2 - at - area::TLB as usize) / 16, old_shift);''').replace('self.cache.data_index.insert(vpage, (e - at - area::TLB as usize) / 16);','self.cache.data_index.insert(vpage, (e - at - area::TLB as usize) / 16, shift);')
a=s.index('    /// After TLBIs by VA:')
b=s.index('    /// New epoch:',a)
s=s[:a]+'''    /// Invalidate data at the mapping granularity. Instruction fetches
    /// still use the conservative range, once per range in the sorted list.
    fn invalidate_pages(&mut self, pages: &[u64]) {
        self.cache.inval_gen = self.cache.inval_gen.wrapping_add(1);
        if self.cache.inval_gen == 0 {
            self.new_epoch();
        }
        let at = self.cache.at;
        let m = self.engine.memory();
        let mut last = None;
        for &page in pages {
            let c = &mut self.cache;
            c.data_index.invalidate(page, m, at + area::TLB as usize, &mut c.victims, &mut c.stats);
            let range = page & RANGE;
            if last != Some(range) {
                c.jump_index.invalidate(range, m, at + area::JC as usize);
                last = Some(range);
            }
        }
    }

'''+s[b:]
a=s.index('            // Only TLBIs by VA:')
b=s.index('                self.cache.stats.tlbi_partial += 1;',a)
part=s[a:b].replace('Keep the first 1 GiB range inline.', 'Keep the first page inline.').replace('different range actually','different page actually').replace('ranges','pages').replace('range','page').replace('va & RANGE','va & DataIndex::PAGE')
s=s[:a]+part+s[b:]
s=s.replace('ix.insert(tag, idx);','ix.insert(tag, idx,30);')
a=s.index('    #[test]\n    fn data_range_index_matches_full_scan')
s=s[:a]+'''    #[test]
    fn data_invalidation_respects_block_size_tags_and_second_ways() {
        let mut ix = DataIndex::new();
        let mut stats = SysJitStats::default();
        let mut victims = vec![0; DataIndex::SLOTS];
        let mut mem = vec![0u8; DataIndex::SLOTS * 16];
        let tags = [
            (0xcd00_0001_0010_1000,12), (0x1_0010_2000,12),
            (0x1_0001_3000,21), (0x1_0020_0000,21),
            (0x1_00a1_3000,30), (0x1_4000_0000,30),
        ];
        for (i,&(tag,shift)) in tags.iter().enumerate() {
            ix.insert(tag,i,shift);
            state::write_u64(&mut mem,16*i,0,tag);
        }
        ix.invalidate(0x1_0010_1fff,&mut mem,0,&mut victims,&mut stats);
        for (i,&(tag,_)) in tags.iter().enumerate() {
            let evict=i%2==0;
            assert_eq!(state::read_u64(&mem,16*i,0),if evict{area::TLB_INVALID}else{tag});
            assert_eq!(victims[i],if evict{tag}else{0});
        }
        assert_eq!(stats.flushed_entries,3);
    }

'''+s[a:]
(src/'vetro-jit/src/sys.rs').write_text(s)
