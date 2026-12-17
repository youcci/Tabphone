from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/machine/parallel.rs')
s=src.read_text()
a=s.index('            left -= done.min(left);')
s=s[:a]+'''
            if done>=512{
                let base=self.cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000;
                let who=if self.cpu.sys.el!=0 {1}else if self.cpu.pc<0x10000000 {2}else{0};
                let mut m=PROFILE.lock().unwrap();
                *m.entry(base|who).or_default()+=done;
                if who==1 && !m.contains_key(&(base|16)) && self.cpu.sys.sp_el[0]>>48==65535 {
                    use vetro_cpu::sys::{AccessReq,SysBus};
                    let mut phys=Phys{cell,core:self.idx,consumer:self.idx,waits:&mut self.waits,mmio:false};
                    let mut bus=MmuBus::new(&mut self.mmu,&mut phys);
                    let mut name=[0u8;16];
                    let regs=vetro_jit::sys::translation_regs(&self.cpu);
                    let va=self.cpu.sys.sp_el[0]+1664;
                    if let Ok(pa)=bus.translate(&regs,va,AccessReq{access:vetro_cpu::Access::Read,el:1,aligned:false}) && bus.read_phys_ram(pa,&mut name) && name[0].is_ascii_alphanumeric() {
                        for (i,c) in name.iter().take_while(|c|c.is_ascii_alphanumeric()||b"._-".contains(*c)).enumerate(){m.insert(base+16+i as u64,1000000+*c as u64);}
                    }
                }
            }
'''+s[a:]
s=s.replace('            // The interpreter\'s accesses', '''            if let SysEvent::Exception{from_el:0,esr,..}=ev && esr>>26==0x15{
                let base=self.cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000;
                let num=self.cpu.x[8].min(4094);
                let mut m=PROFILE.lock().unwrap();
                *m.entry((1<<48)|base|num).or_default()+=1;
                if old_pc<0x1000000 { *m.entry((2<<48)|(base<<12)|old_pc).or_default()+=1; }
            }
            // The interpreter's accesses''')
s+=Path('milestone/sample.py').read_text().split('s+="""')[1].split('"""')[0].replace('if *v>200000','if *v>200000 || (*k>>48!=0 && *v>25)')
src.write_text(s)
