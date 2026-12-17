from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/machine/parallel.rs')
s=src.read_text().replace('            left -= done.min(left);','''            #[cfg(target_arch="wasm32")]
            if done>=512{
                let base=self.cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000;
                let who=if self.cpu.sys.el!=0 {1}else if self.cpu.pc<0x10000000 {2}else{0};
                let mut m=PROFILE.lock().unwrap();
                *m.entry(base|who).or_default()+=done;
            }
            left -= done.min(left);''')
s+="""
static PROFILE:std::sync::Mutex<std::collections::BTreeMap<u64,u64>>=std::sync::Mutex::new(std::collections::BTreeMap::new());
static LIST:std::sync::Mutex<Vec<u64>>=std::sync::Mutex::new(Vec::new());
#[unsafe(no_mangle)]
pub extern "C" fn vetro_steps_by_root()->u64{
 let mut m=PROFILE.lock().unwrap();
 let mut list=LIST.lock().unwrap();
 list.clear();
 for (k,v) in m.iter(){
    if *v>200000{list.push(*k);list.push(*v);}
 }
 m.clear();
 (list.as_ptr() as u64)<<32 | list.len() as u64
}
"""
src.write_text(s)
s=Path('milestone/variant.py').read_text()
a=s.index('  if(!self.probed');b=s.index('  const steps=executed();',a)
s=s[:a]+'''  const packet=swaps?.vetro_steps_by_root();
  if(packet){
    const r=new BigUint64Array(swaps.memory.buffer,Number(BigInt.asUintN(32,packet>>32n)),Number(packet&0xffffffffn));
    console.log('TRACE '+Math.round(now),JSON.stringify(Array.from(r,Number)));
  }
'''+s[b:]
Path('milestone/printstat.py').write_text(s)
