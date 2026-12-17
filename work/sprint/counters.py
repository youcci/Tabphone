from pathlib import Path
src=Path('sprint/parallel.rs').read_text()
fields='jit_steps runs resolves calls blocks modules adopted adopted_modules epochs svcs host_lds host_sts jc_evicts jc_ctx run_one run_cold look_new look_cold look_one look_wait tlb_fills flushed_entries base_switches faults tlb_flushes resets wasm_bytes'.split()
Path('sprint/names.txt').write_text('executed '+' '.join(fields))
code='''
static OBSERVED: [std::sync::atomic::AtomicU64;128]=[const{std::sync::atomic::AtomicU64::new(0)};128];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_observed()->*const std::sync::atomic::AtomicU64{
    OBSERVED.as_ptr()
}
impl ParCore{
 fn observe(&self){
   if let Some(jit)=self.jit.as_ref() {
     let s=jit.stats();
     for (i,v) in [self.executed,''' + ','.join('s.'+f for f in fields)+'''].into_iter().enumerate(){
       OBSERVED[self.idx*32+i].store(v,Ordering::Relaxed);
     }
   }
 }
}
'''
Path('Vetro/crates/vetro-machine/src/machine/parallel.rs').write_text(src.replace('        board.cores.parallel_steps.fetch_add(', '        self.core.observe();\n        board.cores.parallel_steps.fetch_add(').replace('            cores.parallel_steps.fetch_add(done,', '            core0.observe();\n            cores.parallel_steps.fetch_add(done,')+code)
s=Path('rhythm/phase.py').read_text().replace('rhythm-app','sprint-app').replace('rhythm/cadence','sprint/runphase').replace('cadence','runphase')
s=s.replace('message.probe={at:', 'message.probe={stats:Array.from(new BigUint64Array(swaps.memory.buffer,swaps.vetro_observed(),128),Number),at:').replace("          console.log('PHASE',","          console.log('COUNTERS',kind,JSON.stringify([input,moves[0],moves.at(-1),final].map(t=>t?.stats)));\n          console.log('PHASE',")
Path('sprint/phase.py').write_text(s)
