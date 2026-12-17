from pathlib import Path
src=Path('relay/trace/Vetro')
p=src/'crates/vetro-machine/src/machine/parallel.rs'
b=Path('relay/base/parallel.rs').read_text().replace('        board.cores.parallel_steps.fetch_add(', '        self.core.observe();\n        board.cores.parallel_steps.fetch_add(').replace('            cores.parallel_steps.fetch_add(done,', '            core0.observe();\n            cores.parallel_steps.fetch_add(done,')
fields='jit_steps runs resolves calls blocks modules reused invalidated_pages faults svcs stops yields epochs tlb_flushes tlb_fills resets host_lds host_sts epochs_regs epochs_tlbi epochs_code base_switches tlbi_partial jc_probes regime_probes memo_hits regime_switches evictions evicted_modules wasm_bytes resolve_hits lookups look_new look_cold look_wait look_one run_cold run_one jc_evicts jc_ctx map_entries front_hits ld_el0 st_el0 flushed_entries flushed_base tlb_scanned published adopted_modules adopted'.split()
assert len(fields)==50
b+="""
static OBSERVED: [std::sync::atomic::AtomicU64;256]=[const{std::sync::atomic::AtomicU64::new(0)};256];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_observed()->*const std::sync::atomic::AtomicU64{
    OBSERVED.as_ptr()
}
impl ParCore{
 fn observe(&mut self){
   if let Some(jit)=self.jit.as_mut(){
    let s=jit.stats();
    for (i,&v) in [FIELDS,self.executed].iter().enumerate(){OBSERVED[self.idx*64+i].store(v,Ordering::Relaxed);}
   }
 }
}
""".replace('FIELDS',','.join('s.'+v for v in fields))
p.write_text(b)
Path('relay/columns').write_text(' '.join(fields)+' executed compileUs adoptedUs placeUs shareUs bytes adoptedJS modulesJS received')
