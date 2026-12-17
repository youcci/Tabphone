from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
orig=Path('milestone/flow')
s=(orig/'state.rs').read_text()
s=s.replace('pub const TLB_TABLES: u32 = 12;', '''// Second kernel bank, with the same relative table offsets as the
    // first. The first EL1 pair starts at index 2, the second at 12.
    pub const BANK_STRIDE: u32 = 10 * TLB_SIZE;
    pub const TLB_TABLES: u32 = 22;''')
s=s.replace('    pub const SIZE: u32 = VBAR_EL1 + 16;', '''    /// Base of the current EL1 bank (state pointer plus bank offset).
    pub const KERNEL_BASE: u32 = VBAR_EL1 + 8;
    pub const SIZE: u32 = VBAR_EL1 + 16;''')
(src/'state.rs').write_text(s)
s=(orig/'translate.rs').read_text().replace('    use ValType::*;\n    let base = match chaining', '    let base = match chaining')
s=s.replace('fn tlb_offset(f: &mut Func, va: u32) {','''fn tlb_base(f: &mut Func, el: u8) {
    f.local_get(0);
    if el == 1 {f.i32_load(area::KERNEL_BASE);}
}

fn tlb_offset(f: &mut Func, va: u32) {''')
s=s.replace('tlb_offset(f, va);\n    f.local_get(0).op','tlb_offset(f, va);\n    tlb_base(f,el);\n    f.op').replace('tlb_offset(&mut f, va);\n            f.local_get(0).op','tlb_offset(&mut f, va);\n            tlb_base(&mut f,el);\n            f.op')
s=s.replace('tlb_offset(f, addr);\n        f.local_get(L_STATE).op', '''tlb_offset(f, addr);
        // Each read/write pair occupies two tables. The low level bit
        // selects EL0 or EL1 even for unprivileged accesses from EL1.
        let el = ((tlb - area::TLB) / area::TLB_SIZE >> 1) & 1;
        tlb_base(f,el as u8);
        f.op''')
s=s.replace('                    validate(&module(&sb, mem));','''                    validate(&module(&sb, mem));
                    validate(&module_chained(&sb,mem,false,Some(Chaining::SharedArgs)));''')
s=s.replace('    fn dispatcher_validates() {','''    fn dispatcher_validates() {
        for count in [false,true] {
            validate(&system_dispatcher(MemoryImport { min:17, shared_max:Some(16384) },count,true));
        }''')
(src/'translate.rs').write_text(s)
s=(orig/'sys.rs').read_text()
s=s.replace('''    /// Software TLB groups, index `el * 2 + half`.
    groups: [TlbGroup; 4],''','''    /// EL0, followed by two independent EL1 table pairs. The kernel
    /// frequently alternates between its trampoline and full mappings.
    groups: [TlbGroup; 6],
    kernel_alt: bool,''').replace('            groups: Default::default(),', '            groups: Default::default(),\n            kernel_alt:false,')
s=s.replace('let (el, h) = ((g / 2) as u8, (g % 2) as u8);','let (el, h) = ((g / 2).min(1) as u8, (g % 2) as u8);')
s=s.replace('let e = at + t as usize + i * 16;','let e = at + bank_offset(g) + t as usize + i * 16;')
s=s.replace('impl<M> Cache<M> {','''/// Offset relative to the first bank in the JIT state area.
fn bank_offset(group:usize)->usize {
    if group>=4 {area::BANK_STRIDE as usize} else {0}
}

impl<M> Cache<M> {
    fn group(&self, el:u8)->usize {
        if el==0 {0} else if self.kernel_alt {4} else {2}
    }''')
s=s.replace('''        for (h, key) in [self.lo, self.hi].into_iter().enumerate() {
            let g = el * 2 + h;''','''        let mut first=self.group(el as u8);
        // Bound by the upper table base, with an independent lower base
        // in each bank. On a third base, evict the less recently used one.
        if el==1 && self.groups[first+1].key.is_some_and(|k| k!=self.hi) {
            self.kernel_alt=!self.kernel_alt;
            first=self.group(1);
        }
        if el==1 {
            state::write_u32(mem,self.at,area::KERNEL_BASE,(self.at+bank_offset(first)) as u32);
        }
        for (h, key) in [self.lo, self.hi].into_iter().enumerate() {
            let g = first+h;''')
s=s.replace('let idx = area::tlb_slot(va) * 16;','let group=self.cache.group(el);\n        let idx = bank_offset(group) + area::tlb_slot(va) * 16;')
s=s.replace('self.cache.groups[(el * 2 + half(old)) as usize]', 'self.cache.groups[group+half(old) as usize]').replace('self.cache.groups[(el * 2 + half(va)) as usize]', 'self.cache.groups[group+half(va) as usize]')
s=s.replace('        for g in &mut self.cache.groups {','''        self.cache.kernel_alt=false;
        state::write_u32(m,at,area::KERNEL_BASE,at as u32);
        for g in &mut self.cache.groups {''')
s=s.replace('for g in 0..4 {','for g in 0..self.cache.groups.len() {')
s=s.replace('let mut scanned = [false; 2];','let mut scanned = [false; 3];').replace('let el = g / 2;','let el = (g / 2).min(1);').replace('!scanned[el]','!scanned[g/2]').replace('scanned[el] = true','scanned[g/2] = true').replace('check(m, at + t as usize + i * 16);','check(m, at + bank_offset(g) + t as usize + i * 16);')
s=s.replace('let g = el * 2;\n        if self.cache.groups[g]', 'let g = self.cache.group(el as u8);\n        if self.cache.groups[g]')
assert 'fn group(&self' in s
(src/'sys.rs').write_text(s)
