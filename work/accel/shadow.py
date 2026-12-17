from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/carryseed.rs')
s=src.read_text().replace('    let Some(value) = compute(cpu, bus, raw) else {','''    ATTEMPTS.fetch_add(1,Ordering::Relaxed);
    let Some(value) = compute(cpu, bus, raw) else {''').replace('    cpu.set_x((raw & 31) as u8, value);\n    true','''    HITS.fetch_add(1,Ordering::Relaxed);
    let id=(cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000,cpu.tpidr_el0,cpu.sp);
    if matches!(cpu.pc,0x180608998|0x180600d44) {
        SAVED.lock().unwrap().insert(id,(cpu.pc+4,value));
    }else if matches!(cpu.pc,0x18060899c|0x180600d48) {
        if let Some((pc,calculated))=SAVED.lock().unwrap().remove(&id) && cpu.pc==pc{
            if calculated==cpu.x[8]{OK.fetch_add(1,Ordering::Relaxed);}else{BAD.fetch_add(1,Ordering::Relaxed);}
        }
    }
    false''')
s+="""
use std::sync::atomic::AtomicU32;
static SAVED:std::sync::Mutex<std::collections::BTreeMap<(u64,u64,u64),(u64,u64)>>=std::sync::Mutex::new(std::collections::BTreeMap::new());
static ATTEMPTS:AtomicU32=AtomicU32::new(0);
static HITS:AtomicU32=AtomicU32::new(0);
static OK:AtomicU32=AtomicU32::new(0);
static BAD:AtomicU32=AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_check_insn(i:usize)->u32 {
    [&ATTEMPTS,&HITS,&OK,&BAD][i].load(Ordering::Relaxed)
}
"""
src.write_text(s)
s=Path('milestone/variant.py').read_text()
a=s.index('  if(!self.probed');b=s.index('  const steps=executed();',a)
s=s[:a]+'''  console.log("TRACE evaluated,matched,verified,wrong",JSON.stringify(Array.from({length:4},(_,i)=>swaps.vetro_check_insn(i))));
'''+s[b:]
Path('accel/stats.py').write_text(s)
