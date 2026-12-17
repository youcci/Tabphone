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
s=Path('pathopt/trim.rs').read_text().replace('fn chain_tail(f: &mut Func, c: Chain) {','''fn inc(f:&mut Func, idx:u32, n:u32){
    let off=area::PROBE+idx*8;
    if n>0 {f.local_get(L_STATE).local_get(L_STATE).i64_load(off).i64_const(n as i64).op(op::I64_ADD).i64_store(off);}
}
fn chain_tail(f: &mut Func, c: Chain) {
    inc(f,10,1);''')

s=s.replace("    t.written &= !placed;", """    let moved_writes=(t.written & placed).count_ones();
    t.written &= !placed;""")
s=s.replace("    let mut pro = Func::default();", """    let mut pro = Func::default();
    let live=((load as u32)>>args).count_ones();
    let w=(t.written as u32).count_ones();
    inc(&mut pro,0,live+placed.count_ones());
    inc(&mut pro,1,w+moved_writes);
    inc(&mut pro,2,live);inc(&mut pro,3,w);
    inc(&mut pro,6,1);
    if placed!=0 {inc(&mut pro,7,1);}
    if multi{inc(&mut pro,8,1);}
    if load & flags !=0 {inc(&mut pro,9,1);}
    if t.written & flags !=0 {inc(&mut pro,11,1);}
""")
s=s.replace("                let r = u32::from(reg);", """                let r = u32::from(reg);
                inc(out,4+u32::from(write),1);
""")
s=s.replace("        if self.count && code == NEXT {","        if code == NEXT {").replace("let at = area::EXITS + 8 * why as u32;","let at = area::PROBE + 8 * (21+why as u32);")
s=s.replace("            if self.flag_writes.packed {", """            let stores = 1 + u32::from(self.flag_writes.packed) + u32::from(self.flag_writes.result) + 2 * u32::from(self.flag_writes.operands);
            inc(f,12,5);inc(f,13,stores);
            if self.flag_writes.packed {""")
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
