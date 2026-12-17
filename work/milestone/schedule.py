from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src')
p=src/'panel.rs';s=p.read_text()
s+="""
// Temporary scheduler probe. Track active producers across worker migrations.
use std::sync::atomic::AtomicU64;
static PRODUCERS:[AtomicU64;8]=[const{AtomicU64::new(0)};8];
static LATEST:AtomicU64=AtomicU64::new(0);
fn mark(cpu:&Cpu){
 let asid=cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000;
 PRODUCERS[((asid>>12)&7) as usize].store(asid,Ordering::Relaxed);
}
pub fn yield_core(cpu:&Cpu,now:u64)->bool{
 if !ENABLED.load(Ordering::Relaxed)||cpu.sys.el!=0{return false;}
 let asid=cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000;
 if PRODUCERS[((asid>>12)&7) as usize].load(Ordering::Relaxed)==asid {
  LATEST.store(now,Ordering::Relaxed);
  return false
 }
 let last=LATEST.load(Ordering::Relaxed);
 last!=0&&now.wrapping_sub(last)<1500000
}
"""
s=s.replace('return crate::panel_motion::instruction(cpu, bus, pc);','mark(cpu); return crate::panel_motion::instruction(cpu, bus, pc);')
s=s.replace('            SEEN.fetch_add','            mark(cpu);\n            SEEN.fetch_add')
p.write_text(s)
p=src/'machine/parallel.rs';s=p.read_text()
s=s.replace('            let (done, ev) = self.stretch(cell, n);','''            #[cfg(target_arch="wasm32")]
            if !main && n>=SLICE/2 && crate::panel::yield_core(&self.cpu,c)
                && !slot.kick_seen() && !slot.has_requests() && !self.irq(cell) {
                let g=crate::board::lock_slot(&slot.sleep);
                if !slot.kick_seen() && !slot.has_requests(){
                    let _=slot.wake.wait_timeout(g,Duration::from_micros(240));
                }
            }
            let (done, ev) = self.stretch(cell, n);''')
p.write_text(s)
