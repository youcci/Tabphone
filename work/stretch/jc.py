from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
prior=Path('stretch/jc-before')
p=src/'state.rs'
s=(prior/p.name).read_text().replace('index `(pc >> 2) & (JC_ENTRIES - 1)`','index from [`jc_slot`]')
a=s.index('    const fn jc_entries()')
s=s[:a]+'''    /// Mix address space and image offset into the index. Guest
    /// frameworks frequently have identical virtual addresses in
    /// different processes. Both tags are still checked in full.
    /// Keep in sync with translate::jump_slot.
    #[inline]
    pub const fn jc_slot(pc: u64, ctx: u32) -> usize {
        (((pc >> 2) as u32 ^ (pc >> 16) as u32 ^ ctx) & (JC_ENTRIES - 1)) as usize
    }

'''+s[a:]
p.write_text(s)
p=src/'driver.rs'
s=(prior/p.name).read_text().replace('((pc >> 2) & (area::JC_ENTRIES as u64 - 1)) as usize','area::jc_slot(pc,ctx)')
p.write_text(s)
p=src/'sys.rs'
s=(prior/p.name).read_text().replace('''    fn insert(&mut self, pc: u64) {
        let pair = ((pc >> 3) as usize) & (area::JC_ENTRIES as usize / 2 - 1);''','''    fn insert(&mut self, pc: u64, ctx: u32) {
        let pair = area::jc_slot(pc,ctx) >> 1;''')
s=s.replace('fn jc_ways(&self, pc: u64)', 'fn jc_ways(&self, pc: u64, ctx: u32)').replace('((pc >> 2) & (area::JC_ENTRIES as u64 - 1)) as usize','area::jc_slot(pc,ctx)')
s=s.replace('self.jc_ways(pc);','self.jc_ways(pc,ctx);').replace('self.jump_index.insert(pc);','self.jump_index.insert(pc,ctx);')
s=s.replace('''        if state::read_u64(mem, e, 0) != pc {
            // Context 0 is never handed out: a zeroed entry is free.
            if state::read_u32(mem, second, 8) != 0 && state::read_u64(mem, second, 0) != pc {
                self.stats.jc_evicts += 1;
            }
            mem.copy_within(e..e + 16, second);
        } else if state::read_u32(mem, e, 8) != ctx {
            self.stats.jc_ctx += 1;
        }''','''        let first = state::read_u32(mem, e, 8);
        // Keep a surviving second way if an invalidation freed the
        // first one. Keys include the translation context even at one PC.
        if first != 0 && (state::read_u64(mem, e, 0) != pc || first != ctx) {
            if state::read_u64(mem, e, 0) == pc { self.stats.jc_ctx += 1; }
            let old = state::read_u32(mem,second,8);
            if old != 0 && (old != ctx || state::read_u64(mem,second,0) != pc) {
                self.stats.jc_evicts += 1;
            }
            mem.copy_within(e..e + 16, second);
        }''')
s=s.replace('entry it replaces, if for another `pc`, moves','entry it replaces, if for another key, moves')
s=s.replace('    #[test]\n    fn jump_range_index_matches_full_scan()', '''    #[test]
    fn same_library_entry_survives_context_and_image_switches() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let mut mem=vec![0u8;16+area::SIZE as usize];
        let pc=0x1_8000_1040;
        for id in 1..=4 {
            c.install_jc(&mut mem,pc,id<<CTX_SHIFT,0x100+id);
        }
        let stride=area::JC_ENTRIES as u64*4;
        for n in 1..=3 {
            c.install_jc(&mut mem,pc+stride*n,1<<CTX_SHIFT,0x102);
        }
        for id in 1..=4 {
            assert_eq!(c.probe_jc(&mem,pc,id<<CTX_SHIFT),Some(id as u8));
        }
        assert_eq!(c.probe_jc(&mem,pc,5<<CTX_SHIFT),None);
        c.jump_index.invalidate(pc & RANGE,&mut mem,c.at+area::JC as usize);
        for id in 1..=4 {
            assert_eq!(c.probe_jc(&mem,pc,id<<CTX_SHIFT),None);
        }
    }

    #[test]
    fn jump_range_index_matches_full_scan()''')
s=s.replace('c.install_jc(&mut mem, pc, 7, 0x103);','c.install_jc(&mut mem,pc,7 | (seed >> 28) as u32,0x103);')
p.write_text(s)
p=src/'translate.rs'
s=(prior/p.name).read_text()
a=s.index('fn chain_tail(')
a=s.rindex('\n\n',0,a)
s=s[:a]+'''

/// Index in area::JC. The Rust host and both generated lookup paths
/// must choose the same pair for each (PC, context).
fn jump_slot(f: &mut Func, pc: u32, state: u32) {
    f.local_get(pc).i64_const(2).op(op::I64_SHR_U).op(op::I32_WRAP_I64);
    f.local_get(pc).i64_const(16).op(op::I64_SHR_U).op(op::I32_WRAP_I64).op(op::I32_XOR);
    f.local_get(state).i32_load(off::CTX).op(op::I32_XOR);
    f.i32_const((area::JC_ENTRIES-1) as i32).op(op::I32_AND);
}'''+s[a:]
a=s.index('    // i = (pc >> 2)')
b=s.index('    f.local_get(s).op(op::I32_ADD)',a)
s=s[:a]+'''    f.local_get(s).i64_load(off::PC).local_set(pc);
    jump_slot(&mut f,pc,s);
    f.local_tee(i).i32_const(4).op(op::I32_SHL);
'''+s[b:]
a=s.index('    f.local_get(L_EXIT_PC).i64_const(2)',s.index('fn chain_tail('))
b=s.index('    f.i32_const(4)',a)
s=s[:a]+'''    jump_slot(f,L_EXIT_PC,L_STATE);
    f.local_tee(i);
'''+s[b:]
p.write_text(s)
