from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/machine/parallel.rs')
s=src.read_text().replace('            // The interpreter\'s accesses', '''            if let SysEvent::Exception{from_el:0,esr,..}=ev{
                let ec=(esr>>26) as u64;
                let id=if ec==0x15 {self.cpu.x[8].min(4094)}else{0};
                let mut m=PROFILE.lock().unwrap();
                *m.entry((1<<48)|(ec<<24)|id).or_default()+=1;
                if old_pc < 1<<42 && (ec!=0x15 || id==4094) {
                    let k=(2<<48)|(ec<<42)|old_pc;
                    *m.entry(k).or_default()+=1;
                    if m[&k]==10 {
                        let regs=vetro_jit::sys::translation_regs(&self.cpu);
                        let mut phys=Phys{cell,core:self.idx,consumer:self.idx,waits:&mut self.waits,mmio:false};
                        let mut bus=MmuBus::new(&mut self.mmu,&mut phys);
                        let mut b=[0;4];
                        if crate::panel::read(&mut bus,&regs,old_pc,&mut b).is_some(){
                            m.insert(k+(1<<48),(u32::from_le_bytes(b) as u64)+10000000000);
                        }
                    }
                }
            }
            // The interpreter's accesses''')
s+=Path('milestone/sample.py').read_text().split('s+="""')[1].split('"""')[0].replace('if *v>200000','if *v>=10')
src.write_text(s)
