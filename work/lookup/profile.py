from pathlib import Path
src=Path('pathopt/trimprobe.py').read_text().replace('orbit/state','lookup/base/state').replace('orbit/sys','lookup/base/sys').replace('orbit/parallel','lookup/base/parallel').replace('pathopt/trim.rs','lookup/base/translate.rs').replace("Path('Vetro/","Path('relay/trace/Vetro/")
src=src[:src.index('    inc(f,10,1);')]+"""    inc(f,29,1);''')
""" +src[src.index("(src/'translate.rs').write_text(s)"):]
exec(src)
path=Path('relay/trace/Vetro/crates/vetro-jit/src/translate.rs')
s=path.read_text()
a=s.index('    fn tlb_hit(')
b=s.index('    /// LDTR/STTR',a)
s=s[:b]+'''
    fn count_hit(&mut self,addr:u32, bytes:u32,tlb:u32,kind:u32){
        let f=&mut self.f;
        let offset = kind*3;
        inc(f,offset,1);
        f.if_(ValType::I32 as u8).i32_const(1).else_();
        inc(f,offset+1,1);
        f.local_get(t32(2)).i64_load(tlb+area::tlb2(0,false)-area::tlb(0,false));
        f.local_get(addr).i64_const((!0xfffu64|(bytes as u64-1))as i64).op(op::I64_AND);
        f.op(op::I64_EQ).if_(BLOCK_EMPTY);
        inc(f,offset+2,1);
        f.end().i32_const(0).end();
    }
'''+s[b:]
for start,slot in [('fn ld_ord(',0),('fn st_ord(',2)]:
 i=s.index('self.tlb_hit(addr, bytes, tlb);',s.index(start))+len('self.tlb_hit(addr, bytes, tlb);')
 s=s[:i]+f'\n            self.count_hit(addr,bytes,tlb,{slot}+sys.el as u32);'+s[i:]
s=s.replace('self.tlb_hit(addr, align, tlb);','''self.tlb_hit(addr, align, tlb);
        self.count_hit(addr,align,tlb,4+((tlb-area::TLB)/area::TLB_SIZE & 1)+if total==align{2}else{0});''')
s=s.replace('self.tlb_hit(t64(4), bytes, tlb);','''self.tlb_hit(t64(4), bytes, tlb);
            self.count_hit(t64(4),bytes,tlb,8);''')
s=s.replace('        self.tlb_hit(va, align as u32, tlb);','''        inc(&mut self.f,27,1);
        self.tlb_hit(va, align as u32, tlb);''').replace('        f.local_get(t32(2)).i32_const(distance as i32)', '        inc(f,28,1);\n        f.local_get(t32(2)).i32_const(distance as i32)')
path.write_text(s)
