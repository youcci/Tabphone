    // Both calls start with CBZ, already executed by the interpreter.
    // Stage disjoint source rows before exposing any result. Keep the
    // last pixel in the guest so it sets every live register and flag.
    fn composite_row(&mut self,cpu:&mut Cpu,bus:&mut MmuBus<impl SysPhys>,regs:&TranslationRegs,entry:u64)->Option<()>{
        let masked=entry==QC_MIX;
        let size=if masked{4}else{3};
        let count=cpu.x[size];
        let ptrs=if masked{4}else{2};
        if !(8..=256).contains(&count)
            || !matches!((masked,cpu.x[30]),(false,0x1845b627c)|(true,0x1845b3934|0x1845b3638))
            || cpu.x[..ptrs].iter().any(|a| a&3!=0 || *a>=(1<<48)-1024)
            || !self.qualified(bus,regs,entry)
        {return None;}
        let n=count as usize-1;
        let bytes=4*n;
        let img=Image{base:cpu.x[0],pitch:bytes as u64,width:n,height:1};
        destination(bus,regs,&img,&mut self.writes,4)?;
        let mut load=|mut va:u64,mut out:&mut[u8]|->Option<()>{
            while !out.is_empty(){
                let len=out.len().min(4096-(va as usize&4095));
                let pa=bus.translate(regs,va,AccessReq{access:Access::Read,el:0,aligned:false}).ok()?;
                if self.writes.iter().any(|&(p,l)|pa<p+l as u64 && p<pa+len as u64)
                    || !bus.read_phys_ram(pa,&mut out[..len]){return None;}
                va+=len as u64;
                out=&mut out[len..];
            }
            Some(())
        };
        self.pair.resize(bytes,0);
        load(cpu.x[1],&mut self.pair)?;
        if masked{
            self.rows.resize(2*bytes,0);
            let (other,mask)=self.rows.split_at_mut(bytes);
            load(cpu.x[2],other)?;
            load(cpu.x[3],mask)?;
            crate::composite::mix(&mut self.pair,other,mask);
        }else{
            crate::composite::modulate(&mut self.pair,cpu.x[2] as u32);
        }
        self.commit(bus);
        for p in &mut cpu.x[..ptrs]{*p+=bytes as u64;}
        cpu.x[size]=1;
        if masked{&MIXED}else{&MODULATED}.fetch_add(n as u32,Ordering::Relaxed);
        LOCAL.fetch_add(1,Ordering::Relaxed);
        Some(())
    }
