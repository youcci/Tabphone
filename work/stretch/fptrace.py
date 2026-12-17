from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/helper.rs')
s=src.read_text().replace('    SCRATCH.with_borrow_mut(|cpu| {','''    if SAMPLER.get()%64==0{
        *HIST.lock().unwrap().entry(word as u64|((rd32(st,off::FPCR) as u64)<<32)).or_default()+=1;
    }
    SAMPLER.set(SAMPLER.get().wrapping_add(1));
    SCRATCH.with_borrow_mut(|cpu| {''')
s+="""
thread_local! { static SAMPLER:core::cell::Cell<u32>=const{core::cell::Cell::new(0)}; }
static HIST:std::sync::Mutex<std::collections::BTreeMap<u64,u64>>=std::sync::Mutex::new(std::collections::BTreeMap::new());
static LIST:std::sync::Mutex<Vec<u64>>=std::sync::Mutex::new(Vec::new());
#[unsafe(no_mangle)]
pub extern "C" fn vetro_steps_by_root()->u64{
 let mut m=HIST.lock().unwrap();
 let mut list=LIST.lock().unwrap();
 list.clear();
 for (k,v) in m.iter(){
    if *v>6{list.push(*k);list.push(*v);}
 }
 m.clear();
 (list.as_ptr() as u64)<<32 | list.len() as u64
}
"""
src.write_text(s)
