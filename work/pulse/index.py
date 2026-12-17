from pathlib import Path
import re
p=Path("Vetro/crates/vetro-jit/src/sys.rs")
s=Path("pulse/orig/sys.rs").read_text()
def repl(a,b,n=1):
 global s
 assert s.count(a)==n,(a,s.count(a))
 s=s.replace(a,b)
def cut(a,b,x):
 global s
 i=s.index(a);j=s.index(b,i)
 s=s[:i]+x+s[j:]
repl('const RANGE: u64', '#[cfg(test)]\nconst RANGE: u64')
repl('physical address). Within a','physical address, mapping shift). Within a')
repl('memo: Option<(u32, u32, u64)>','memo: Option<(u32, u32, u64, u8)>')
repl('/// A ready region: its jump cache word.\n    Hot(u32),\n    Translate(u64),','''/// A ready region: its jump cache word and fetch mapping shift.
    Hot(u32, u8),
    Translate(u64, u8),''')
cut('// Group jump cache pairs','/// A TLBI inside','''// Inspect the MMU immediately after a successful translation, before
// another access can displace it. Only 4 KiB regimes use partial TLBIs.
// Unknown mappings conservatively cover the largest possible block.
fn mapping_shift(regs: &TranslationRegs, mmu: &Mmu, va: u64) -> u8 {
    if regs.sctlr & sctlr::M == 0 {
        return 12;
    }
    match mmu.tlb().cached_block_size(va) {
        Some(4096) => 12,
        Some(0x20_0000) => 21,
        _ => 30,
    }
}

/// Index jump cache and software TLB slots by the guest mapping that supplied them.
''')
cut('    prev: u16,\n    next: u16,','    const PAGE: u64','''    prev: u32,
    next: u32,
}
struct MappingIndex<const N: usize, const H: usize> {
    links: Box<[Link]>,
    shifts: Box<[u8]>,
}
type JumpIndex = MappingIndex<{area::JC_ENTRIES as usize}, {area::JC_ENTRIES as usize / 2}>;
type DataIndex = MappingIndex<{(area::TLB_TABLES * area::TLB_ENTRIES) as usize}, {1 << 14}>;
impl<const N: usize, const H: usize> MappingIndex<N,H> {
    const SLOTS: usize = N;
    const HEADS: usize = H;
''')
repl('assert!(Self::SLOTS + Self::HEADS <= u16::MAX as usize);','assert!(Self::HEADS.is_power_of_two() && Self::SLOTS + Self::HEADS <= u32::MAX as usize);')
a=s.index('impl<const N:');b=s.index('    fn invalidate(',a)
s=s[:a]+s[a:b].replace('as u16','as u32')+s[b:]
cut('    fn invalidate(\n        &mut self,\n        va: u64,','/// The known blocks','''    /// Relink the displaced first way without hashing its address again.
    fn displace(&mut self, from: usize, to: usize) {
        self.unlink(to + 1);
        let link = core::mem::take(&mut self.links[from + 1]);
        debug_assert_ne!(link.prev, 0);
        self.links[link.prev as usize].next = (to + 1) as u32;
        if link.next != 0 {
            self.links[link.next as usize].prev = (to + 1) as u32;
        }
        self.links[to + 1] = link;
        self.shifts[to] = self.shifts[from];
    }

    /// Check all three mapping sizes across ASIDs, ignoring any top byte tag.
    /// The callback also discards stale links remaining after bulk flushes.
    #[inline]
    fn remove(&mut self, va: u64, mut evict: impl FnMut(usize, u8, u8) -> bool) {
        for shift in [12, 21, 30] {
            let mut n = self.links[Self::head(va, shift)].next as usize;
            while n != 0 {
                let i = n - 1;
                let next = self.links[n].next as usize;
                if evict(i, self.shifts[i], shift) {
                    self.unlink(n);
                }
                n = next;
            }
        }
    }

    fn invalidate_code(&mut self, va: u64, m: &mut [u8], base: usize) {
        self.remove(va, |i, size, shift| {
            if size != shift { return false; }
            let e = base + i * 16;
            if ((state::read_u64(m, e, 0) ^ va) & Self::PAGE) >> shift != 0 {
                return false;
            }
            m[e..e+16].fill(0);
            true
        });
    }

    fn invalidate(
        &mut self,
        va: u64,
        m: &mut [u8],
        base: usize,
        victims: &mut [u64],
        stats: &mut SysJitStats,
    ) {
        self.remove(va, |i, size, shift| {
            stats.tlb_scanned += 1;
            let tag = state::read_u64(m, base + i * 16, 0);
            if tag == area::TLB_INVALID { return true; }
            if size != shift || ((tag ^ va) & Self::PAGE) >> shift != 0 { return false; }
            victims[i] = tag;
            state::write_u64(m, base + i * 16, 0, area::TLB_INVALID);
            stats.flushed_entries += 1;
            true
        });
    }
}

''')
repl('let pa = match e.memo.filter','let (pa, shift) = match e.memo.filter')
repl('Some((_, _, pa)) => {\n                stats.memo_hits += 1;\n                pa','Some((_, _, pa, shift)) => {\n                stats.memo_hits += 1;\n                (pa, shift)')
repl('Ok(pa) => pa,\n                    Err(_) => {\n                        stats.look_one', 'Ok(pa) => (pa,mapping_shift(regs,mmu,pc)),\n                    Err(_) => {\n                        stats.look_one')
repl('e.memo = Some((ctx, generation, pa));','e.memo = Some((ctx, generation, pa, shift));')
repl('Look::Hot(w)', 'Look::Hot(w, shift)',4)
repl('Look::Translate(pa)', 'Look::Translate(pa, shift)',2)
repl('ctx: u32, w: u32) {\n        self.jump_index.insert(pc, ctx);','ctx: u32, w: u32, shift: u8) {\n        let i = area::jc_slot(pc,ctx);')
repl('            mem.copy_within(e..e + 16, second);\n        }','''            self.jump_index.displace(i,i^1);
            mem.copy_within(e..e + 16, second);
        }
        self.jump_index.insert(pc,i,shift);''')
cut('        // A successful translated access has just populated','        let tables = [Some(area::tlb(el, write))','''        let shift = mapping_shift(&self.regs,self.mmu,va);
''')
repl('self.cache.install_jc(mem, pc, ctx, w);','self.cache.install_jc(mem, pc, ctx, w, shift);')
repl('self.cache.install_jc(m, pc, ctx, w);','self.cache.install_jc(m, pc, ctx, w, shift);')
repl('let w = match look {\n                Look::Hot(w, shift) => w,','let (w, shift) = match look {\n                Look::Hot(w, shift) => (w, shift),')
repl('Ok(c) => jc_word(&c),','Ok(c) => (jc_word(&c),shift),')
cut('    /// Invalidate data at the mapping','    fn invalidate_pages','''    /// Invalidate both instruction and data translations at mapping granularity.
''')
cut('        let mut last = None;\n        for &page in pages {','    /// New epoch:', '''        for &page in pages {
            let c = &mut self.cache;
            c.data_index.invalidate(page, m, at + area::TLB as usize, &mut c.victims, &mut c.stats);
            c.jump_index.invalidate_code(page, m, at + area::JC as usize);
        }
    }

''')
s=re.sub(r'(c\.install_jc\(&mut [^;]+)\);',r'\1, 30);',s)
s=re.sub(r'Look::Translate\(([a-z_]+(?:\.0)?)\)',r'Look::Translate(\1, 12)',s)
s=s.replace('.jump_index.invalidate(','.jump_index.invalidate_code(')
cut('            let bucket = JumpIndex::bucket(range);','        }\n    }\n\n    /// The cold front','')
repl('    fn jump_range_index_matches_full_scan()', '''    fn jump_invalidation_matches_mapping_across_contexts_and_way_moves() {
        let mut c: Cache<()> = Cache::new(1, 16);
        let mut m = vec![0u8; 16 + area::SIZE as usize];
        let base = c.at + area::JC as usize;
        let pc = 0x1_8000_1040;
        // Find another context in the same first way. Replacing it must
        // move the mapping metadata with the original code.
        let a = 1;
        let b = (2..).find(|&id| area::jc_slot(pc,id) == area::jc_slot(pc,a)).unwrap();
        c.install_jc(&mut m,pc,a,0x103,12);
        c.install_jc(&mut m,pc,b,0x207,21);
        c.install_jc(&mut m,pc + 0x20_0000,a,0x309,30);
        c.jump_index.invalidate_code(0xab00_0001_8000_2000,&mut m,base);
        assert!(c.probe_jc(&m,pc,b).is_none());
        assert!(c.probe_jc(&m,pc,a).is_some());
        assert!(c.probe_jc(&m,pc + 0x20_0000,a).is_none());
        c.jump_index.invalidate_code(pc,&mut m,base);
        assert!(c.probe_jc(&m,pc,a).is_none());
    }

    #[test]
    fn jump_range_index_matches_full_scan()''')
p.write_text(s)
