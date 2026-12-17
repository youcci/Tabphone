from pathlib import Path
exec(Path('chron/stats.py').read_text().split("a=s.index('    fn aligned_hit")[0])
s=s.replace('    inc(f,29,1);','''    inc(f,29,1);
    f.local_get(L_EXIT_PC).i64_const(0x7ffffff).op(op::I64_AND).i64_const(0x800).op(op::I64_EQ).if_(BLOCK_EMPTY);
    inc(f,20,1);
    f.end();''').replace('    miss(f);\n    f.br_if(1);','''    inc(f,21,1);
    miss(f);
    f.br_if(1);
    inc(f,22,1);''')
s=s.replace('        t.bb(bb, multi);','''        inc(&mut t.f,0,1);
        if r.sys.is_some_and(|s|s.el==0)&& (bb.pc&0x7ffffff)>=0x800 && (bb.pc&0x7ffffff)<0xa00 {
            inc(&mut t.f,1,1);
            inc(&mut t.f,2,bb.insns.len() as u32);
            match bb.pc&0xfff{
             0x800=>inc(&mut t.f,3,1),0x808=>inc(&mut t.f,4,1),0x828=>inc(&mut t.f,5,1),0x884=>inc(&mut t.f,6,1),0x8bc=>inc(&mut t.f,7,1),0x848=>inc(&mut t.f,8,1),
             _=>inc(&mut t.f,9,1)
            }
        }
        t.bb(bb, multi);''')
s=s.replace('    let mut pro = Func::default();','''    let mut pro = Func::default();
    let msg=r.sys.is_some_and(|s|s.el==0) && r.bbs.iter().any(|b| (b.pc&0x7ffffff)>=0x800 && (b.pc&0x7ffffff)<0xa00);
    inc(&mut pro,10,1);
    if multi{inc(&mut pro,11,1);}
    if n>1{
       pro.local_get(L_NEXT).i32_const(r.entry_index() as i32).op(op::I32_EQ).if_(BLOCK_EMPTY);
       inc(&mut pro,12,1);pro.end();
    }
    if msg{
      inc(&mut pro,13,1);
      inc(&mut pro,14,(load as u32).count_ones());
      inc(&mut pro,15,(t.written as u32).count_ones());
    }
    inc(&mut pro,16,(load as u32).count_ones());
    inc(&mut pro,17,(t.written as u32).count_ones());
    if n>=5{inc(&mut pro,18,1);}
    if n==1{inc(&mut pro,19,1);}
''')
s=s.replace('        self.tlb_hit(addr, bytes, tlb);\n        let distance', '''        self.tlb_hit(addr, bytes, tlb);
        let x=if (self.pc&0x7ffffff)>=0x800 && (self.pc&0x7ffffff)<0xa00 {23}else{26};
        inc(&mut self.f,x,1);
        let distance''').replace('        f.local_get(t32(2)).i32_const(distance as i32)', '''        inc(f,x+1,1);
        f.local_get(t32(2)).i32_const(distance as i32)''',1).replace('        f.op(op::I64_EQ).end();\n    }\n\n    // User data','''        f.op(op::I64_EQ).if_(ValType::I32 as u8).i32_const(1).else_();
        inc(f,x+2,1);f.i32_const(0).end().end();
    }

    // User data''')
assert 'inc(f,x+2' in s
p.write_text(s)
