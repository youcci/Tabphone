from pathlib import Path
import shutil
base=Path('smooth/lab')
for d in ['Vetro/crates/vetro-machine/src','Vetro/crates/vetro-jit/src','Vetro/web/node','app']:
 shutil.copytree(d,base/d,dirs_exist_ok=True)
code=Path('pathopt/trimprobe.py').read_text().replace("src=Path('Vetro/","src=Path('smooth/lab/Vetro/").replace("Path('Vetro/crates/vetro-machine/src/machine/parallel.rs').write_text", "Path('smooth/lab/Vetro/crates/vetro-machine/src/machine/parallel.rs').write_text")
for f in ['state','sys','translate','parallel']:
 old='orbit/'+f if f!='translate' else 'pathopt/trim'
 new='Vetro/crates/vetro-jit/src/'+f if f!='parallel' else 'Vetro/crates/vetro-machine/src/machine/parallel'
 code=code.replace(old+'.rs',new+'.rs')
code=code[:code.index('    inc(f,10,1);')]+"""    inc(f,29,1);''')
""" +code[code.index("(src/'translate.rs').write_text(s)"):]
exec(code)
p=src/'translate.rs'
s=p.read_text()
a=s.index('    fn aligned_hit(')
b=s.index('        let f = &mut self.f;',a)+len('        let f = &mut self.f;')
s=s[:b]+'''
        let idx=if tlb==area::tlb(0,false){0}else if tlb==area::tlb(0,true){5}else{10};
        inc(f,idx,1);
        f.if_(ValType::I32 as u8).i32_const(1).else_();
        inc(f,idx+1,1);
        f.local_get(t32(2)).i64_load(tlb).local_get(addr).op(op::I64_XOR);
        f.i64_const(0x00ff_ffff_ffff_f000).op(op::I64_AND).op(op::I64_EQZ).if_(BLOCK_EMPTY);
        inc(f,idx+2,1);f.end();
        f.local_get(t32(2)).i64_load(tlb).local_get(addr).op(op::I64_XOR);
        f.i64_const(0xff00_0000_0000_0000u64 as i64).op(op::I64_AND).op(op::I64_EQZ).if_(BLOCK_EMPTY);
        inc(f,idx+3,1);f.end();
        f.local_get(t32(2)).i64_load(tlb+distance);
        f.local_get(addr).i64_const((!0xfffu64|(bytes as u64-1))as i64).op(op::I64_AND);
        f.op(op::I64_EQ).if_(BLOCK_EMPTY);
        inc(f,idx+4,1);f.end().i32_const(0).end();
''' +s[b:]
start=s.index('        self.tlb_hit(t64(4), total, area::tlb(el, false));')
end=s.index('        self.refill_atomic(total);',start)
s=s[:start]+'''
        let f=&mut self.f;
        let ix=if el==0 {15}else{20};
        inc(f,ix,1);
        let distance=area::tlb2(0,false)-area::tlb(0,false);
        for (i,tlb) in [area::tlb(el,false),write].into_iter().enumerate(){
            self.tlb_hit(t64(4),total,tlb);
            let f=&mut self.f;
            let index=ix+1+i as u32*2;
            f.if_(ValType::I32 as u8).i32_const(1).else_();
            inc(f,index,1);
            f.local_get(t32(2)).i64_load(tlb+distance);
            f.local_get(t64(4)).i64_const((!0xfffu64|(total as u64-1))as i64).op(op::I64_AND);
            f.op(op::I64_EQ).if_(BLOCK_EMPTY);
            inc(f,index+1,1);f.end().i32_const(0).end();
        }
        self.f.op(op::I32_AND);
''' +s[end:]
s=s.replace('        self.refill_atomic(total);','''        let f=&mut self.f;
        f.if_(ValType::I32 as u8).i32_const(1).else_();
        inc(f,25+el as u32,1);f.i32_const(0).end();
        self.refill_atomic(total);''',1)
p.write_text(s)
