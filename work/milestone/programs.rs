            #[cfg(target_arch="wasm32")]
            if done>=512 && self.cpu.sys.el==0 {
                let regs=vetro_jit::sys::translation_regs(&self.cpu);
                let base=regs.ttbr0 & 0x0000_ffff_ffff_f000;
                if matches!(base,0x837ba000|0x425ac000|0xdc903000|0x49b33000|0x47677000|0x55435000|0xcb481000) && VISITED.lock().unwrap().insert(base) {
                    let mut phys=Phys { cell,core:self.idx,consumer:self.idx,waits:&mut self.waits,mmio:false };
                    let mut bus=MmuBus::new(&mut self.mmu,&mut phys);
                    let mut meta=[0u8;4096];
                    let prefix=b"executable_path=";
                    if crate::panel::read(&mut bus,&regs,0x170000000-4096,&mut meta).is_some()
                        && let Some(n)=meta.windows(prefix.len()).position(|q|q==prefix)
                        && let Some(s)=meta[n+prefix.len()..].split(|b|*b==0).next()
                        && let Some(name)=s.rsplit(|x|*x==b'/').next()
                        && name.len()<64 && name.iter().all(|c|c.is_ascii_alphanumeric()||b".-_".contains(c)) {
                        let mut out=PROFILE.lock().unwrap();
                        for (i,c) in name.iter().enumerate(){out.insert(base+16+i as u64,1000000+*c as u64);}
                    }
                }
            }
