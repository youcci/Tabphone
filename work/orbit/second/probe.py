from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
s=Path('orbit/state.rs').read_text().replace('pub const SIZE: u32 = VBAR_EL1 + 16;', 'pub const PROBE:u32=VBAR_EL1+16;pub const SIZE:u32=PROBE+256;')
(src/'state.rs').write_text(s)
s=Path('orbit/sys.rs').read_text().replace('pub trait SysJitDyn {','pub trait SysJitDyn { fn sample(&mut self)->[u64;32]{[0;32]}').replace('impl<E: Engine> SysJitDyn for SysJit<E> {','''impl<E: Engine> SysJitDyn for SysJit<E> {
    fn sample(&mut self)->[u64;32]{
        let at=self.cache.at;
        let m=self.engine.memory();
        core::array::from_fn(|i|state::read_u64(m,at,area::PROBE+(8*i)as u32))
    }
''')
(src/'sys.rs').write_text(s)
s=Path('orbit/second/candidate.rs').read_text().replace('fn chain_tail(f: &mut Func, c: Chain) {','''fn inc(f:&mut Func, idx:u32, n:u32){
    let off=area::PROBE+idx*8;
    if n>0 {f.local_get(L_STATE).local_get(L_STATE).i64_load(off).i64_const(n as i64).op(op::I64_ADD).i64_store(off);}
}
fn chain_tail(f: &mut Func, c: Chain) {
    inc(f,10,1);''')
s=s.replace('    miss(f);\n    f.if_(BLOCK_EMPTY);','    miss(f);\n    f.if_(BLOCK_EMPTY);\n    inc(f,11,1);').replace('    miss(f);\n    f.br_if(1);','    miss(f);\n    f.br_if(1);\n    inc(f,12,1);')
s=s.replace('        let mut delta = 0;\n        for insn in &ops[..n]', '''        let mut prev=None;
        let mut checks=0;
        let mut writes_index=false;
        for insn in &ops[..n] {
            let t=Transfer::decode(insn).unwrap();
            let legacy=matches!(*insn,Insn::LdSt {addr:AddrMode::Imm{index:Index::Offset,..},..} | Insn::LdStPair{index:Index::Offset, signed:false,..}|Insn::Simd(SimdInsn::Mem(VecMemInsn::Pair{scale:4,index:Index::Offset,..})));
            let key=(t.size,t.offset&((1i64<<t.size)-1));
            if !legacy || prev!=Some(key){checks+=1}
            prev=legacy.then_some(key);
            writes_index|=t.advance!=0;
        }
        inc(&mut self.f,0,1);
        inc(&mut self.f,1,n as u32);
        if checks>1{
            inc(&mut self.f,2,1);inc(&mut self.f,3,n as u32);inc(&mut self.f,4,checks-1);
            inc(&mut self.f,if writes_index{5}else{6},n as u32);
        }
        let mut delta = 0;
        for insn in &ops[..n]''')
s=s.replace('        // A miss must retain each access', '        inc(&mut self.f,7,1);\n        // A miss must retain each access')
s=s.replace('    let mut pro = Func::default();','''    let mut pro = Func::default();
    inc(&mut pro,13,1);
    inc(&mut pro,14,(load>>args).count_ones());
    inc(&mut pro,15,t.written.count_ones());
    if multi{inc(&mut pro,16,1);}
    if vsync.is_some(){inc(&mut pro,17,1);}
    if load & flags != 0 {inc(&mut pro,18,1);}
    if t.written & flags != 0 {inc(&mut pro,19,1);}''',1)
s=s.replace('        self.fl = Fl::Unknown;\n        self.sp_ok = false;', '        inc(&mut self.f,20,1);\n        self.fl = Fl::Unknown;\n        self.sp_ok = false;')
s=s.replace('        // Each read/write pair occupies two tables.', '        inc(f,8,1);\n        // Each read/write pair occupies two tables.')
s=s.replace('        if self.count && code == NEXT {','        if code == NEXT {').replace('let at = area::EXITS + 8 * why as u32;','let at = area::PROBE + 8 * (21+why as u32);')
s=s.replace("let distance = area::tlb2(sys.el, !load) - tlb;", "let distance = area::tlb2(sys.el, !load) - tlb;self.f.i32_const(0).local_set(t32(1));").replace("f.local_get(t32(2)).i32_const(distance", "f.i32_const(1).local_set(t32(1));f.local_get(t32(2)).i32_const(distance")
s=s.replace('        inc(&mut self.f,0,1);','        self.f.local_get(t32(1)).if_(BLOCK_EMPTY); inc(&mut self.f,9,1);inc(&mut self.f,28,n as u32);self.f.end(); inc(&mut self.f,0,1);')
(src/'translate.rs').write_text(s)
s=Path('orbit/parallel.rs').read_text().replace('        board.cores.parallel_steps.fetch_add(', '        self.core.observe();\n        board.cores.parallel_steps.fetch_add(').replace('            cores.parallel_steps.fetch_add(done,', '            core0.observe();\n            cores.parallel_steps.fetch_add(done,')
s+="""
static OBSERVED: [std::sync::atomic::AtomicU64;128]=[const{std::sync::atomic::AtomicU64::new(0)};128];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_observed()->*const std::sync::atomic::AtomicU64{
    OBSERVED.as_ptr()
}
impl ParCore{
 fn observe(&mut self){
   if let Some(jit)=self.jit.as_mut(){
    for (i,&v) in jit.sample().iter().enumerate(){OBSERVED[self.idx*32+i].store(v,Ordering::Relaxed);}
    OBSERVED[self.idx*32+31].store(self.executed,Ordering::Relaxed);
   }
 }
}
"""
Path('Vetro/crates/vetro-machine/src/machine/parallel.rs').write_text(s)
