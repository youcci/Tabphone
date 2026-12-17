from pathlib import Path
src=Path('Vetro/crates')
lab=Path('smooth/lab/Vetro/crates')
name='vetro-jit/src/state.rs'
s=(src/name).read_text().replace('pub const SIZE: u32 = VBAR_EL1 + 16;', 'pub const PROBE:u32=VBAR_EL1+16;pub const SIZE:u32=PROBE+16+65536*8;')
(lab/name).write_text(s)
name='vetro-jit/src/sys.rs'
s=(src/name).read_text().replace('pub trait SysJitDyn {','pub trait SysJitDyn { fn probe(&mut self)->usize{0}').replace('impl<E: Engine> SysJitDyn for SysJit<E> {','''impl<E: Engine> SysJitDyn for SysJit<E> {
    fn probe(&mut self)->usize{
        self.engine.memory().as_ptr() as usize+self.cache.at+area::PROBE as usize
    }
''')
(lab/name).write_text(s)
name='vetro-jit/src/translate.rs'
s=(src/name).read_text().replace('        t.bb(bb, multi);','''        if r.sys.is_some_and(|s| s.el==0)&&bb.max_steps()!=0{
            let f=&mut t.f;
            let p=area::PROBE;
            f.local_get(L_STATE).local_get(L_STATE).i32_load(p);
            f.i32_const(bb.max_steps()as i32).op(op::I32_ADD).local_tee(t32(1)).i32_store(p);
            f.local_get(t32(1)).i32_const(32749).op(op::I32_GE_U).if_(BLOCK_EMPTY);
            f.local_get(L_STATE).local_get(t32(1)).i32_const(32749).op(op::I32_SUB).i32_store(p);
            f.local_get(L_STATE).local_get(L_STATE).i32_load(p+4).local_tee(t32(0));
            f.i32_const(65535).op(op::I32_AND).i32_const(3).op(op::I32_SHL).op(op::I32_ADD);
            f.local_get(L_STATE).i64_load(off::TTBR0).i64_const(0xfffff000).op(op::I64_AND);
            f.i64_const(32).op(op::I64_SHL).i64_const((bb.pc & 0x0fff_ffff_ffff)as i64).op(op::I64_OR).i64_store(p+16);
            f.local_get(L_STATE).local_get(t32(0)).i32_const(1).op(op::I32_ADD).i32_store(p+4);
            f.end();
        }
        t.bb(bb, multi);''')
(lab/name).write_text(s)
name='vetro-machine/src/machine/parallel.rs'
s=(src/name).read_text().replace('        board.cores.parallel_steps.fetch_add(', '        self.core.observe();\n        board.cores.parallel_steps.fetch_add(').replace('            cores.parallel_steps.fetch_add(done,', '            core0.observe();\n            cores.parallel_steps.fetch_add(done,')
s+="""
static OBSERVED: [std::sync::atomic::AtomicU32;8]=[const{std::sync::atomic::AtomicU32::new(0)};8];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_observed()->*const std::sync::atomic::AtomicU32{
    OBSERVED.as_ptr()
}
impl ParCore{
 fn observe(&mut self){
   if let Some(jit)=self.jit.as_mut(){
    OBSERVED[self.idx].store(jit.probe() as u32,Ordering::Relaxed);
   }
 }
}
"""
(lab/name).write_text(s)
