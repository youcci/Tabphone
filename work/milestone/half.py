from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
s=(src/'state.rs').read_text()
a=s.index('    // Second kernel bank')
b=s.index('    ///',s.index('pub const TLB_TABLES',a))
s=s[:a]+'''    pub const TLB_TABLES: u32 = 12;
    /// Split each kernel table into two independently tagged banks.
    pub const BANK_STRIDE: u32 = TLB_SIZE / 2;
    pub const fn entries(el:u8)->u32 {
        if el==0 {TLB_ENTRIES} else {TLB_ENTRIES/2}
    }
'''+s[b:]
s=s.replace('Base of the current EL1 bank (state pointer plus bank offset).','Offset of the current EL1 bank relative to the JIT state.')
(src/'state.rs').write_text(s)
s=(src/'sys.rs').read_text().replace('(self.at + bank_offset(first)) as u32','bank_offset(first) as u32').replace('area::KERNEL_BASE, at as u32','area::KERNEL_BASE, 0')
s=s.replace('scanned += area::TLB_ENTRIES as u64;', 'scanned += area::entries(el) as u64;')
s=s.replace('for i in 0..area::TLB_ENTRIES as usize {','for i in 0..area::entries(el as u8) as usize {')
s=s.replace('bank_offset(group) + area::tlb_slot(va) * 16','bank_offset(group) + (area::tlb_slot(va) & (area::entries(el) as usize - 1)) * 16')
(src/'sys.rs').write_text(s)
s=(src/'translate.rs').read_text()
a=s.index('fn tlb_base(');b=s.index('/// The software TLB paths',a)
s=s[:a]+'''fn tlb_offset(f: &mut Func, va: u32,el:u8) {
    f.local_get(va).i64_const(8).op(op::I64_SHR_U);
    f.op(op::I32_WRAP_I64).i32_const(((area::entries(el) - 1) << 4) as i32).op(op::I32_AND);
    f.local_get(0);
    if el==1 { f.local_get(0).i32_load(area::KERNEL_BASE).op(op::I32_ADD); }
}

'''+s[b:]
s=s.replace('tlb_offset(f, va);\n    tlb_base(f, el);','tlb_offset(f,va,el);').replace('tlb_offset(&mut f, va);\n            tlb_base(&mut f, el);','tlb_offset(&mut f,va,el);')
s=s.replace('        tlb_offset(f, addr);\n','').replace('tlb_base(f, el as u8);','tlb_offset(f,addr,el as u8);')
(src/'translate.rs').write_text(s)
