from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs')
s=src.read_text().replace('        let op = match entry {','''        if entry==CI_MATRIX && qualified(bus,regs,entry){
            let mut context=[0;32];
            let mut desc=[0;16];
            let mut image=[0;32];
            let mut color=[0;40];
            read(bus,regs,cpu.x[0],&mut context)?;
            read(bus,regs,wide(&context,0),&mut desc)?;
            read(bus,regs,wide(&desc,0),&mut image)?;
            read(bus,regs,wide(&desc,8),&mut color)?;
            let info=[cpu.x[30],cpu.fpcr as u64,cpu.fpsr as u64,wide(&context,8),wide(&context,16),wide(&context,24),wide(&image,8).min(65536),wide(&image,16).min(65536),wide(&image,24),color.chunks_exact(2).filter(|c|c[1]&124==124).count() as u64];
            let mut p=TRACE.lock().unwrap();
            *p.entry(info).or_default()+=1;
            return None;
        }
        let op = match entry {''')
s+="""
static TRACE:std::sync::Mutex<std::collections::BTreeMap<[u64;10],u64>>=std::sync::Mutex::new(std::collections::BTreeMap::new());
static LIST:std::sync::Mutex<Vec<u64>>=std::sync::Mutex::new(Vec::new());
#[unsafe(no_mangle)]
pub extern "C" fn vetro_steps_by_root()->u64{
 let mut m=TRACE.lock().unwrap();
 if m.is_empty(){return 0;}
 let mut list=LIST.lock().unwrap();
 list.clear();
 for (k,v) in m.iter(){
    list.extend_from_slice(k);list.push(*v);
 }
 m.clear();
 (list.as_ptr() as u64)<<32 | list.len() as u64
}
"""
src.write_text(s)
