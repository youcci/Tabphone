    // The verified caller allocates separate scratch space on the stack.
    // Leave the last colored pixel and any trailing clear pixels to the
    // guest. Its real loop sets the final scratch registers, NZCV and PC.
    fn tint_row(&mut self, cpu:&mut Cpu, bus:&mut MmuBus<impl SysPhys>, regs:&TranslationRegs) -> Option<()> {
        let [dst,src,len,coefficients]=[cpu.x[0],cpu.x[1],cpu.x[2],cpu.x[3]];
        if cpu.fpcr!=0 || cpu.fpsr & 0x18 != 0x18 || cpu.x[30]!=0x1845b391c
            || !(3..=4096).contains(&len) || dst!=cpu.sp || dst==0 || src==0 || coefficients==0
            || cpu.x[22]!=src || cpu.x[20]!=len || cpu.x[19]!=coefficients
            || !self.qualified(bus,regs,QC_TINT) {return None;}
        let end=dst.checked_add(len*4)?;
        if end > 1<<48 {return None;}
        for (addr,bytes) in [(src,len*4),(coefficients,80)] {
            if addr<end && addr.checked_add(bytes)?>dst {return None;}
        }
        // The inverse of 255 and the two component shifts live in
        // separate constant pages. Revalidate them on each call.
        let mut constant=[0;4];let mut shifts=[0;8];let mut m=[0;80];
        read(bus,regs,0x1846fe8a0,&mut constant)?;
        read(bus,regs,0x1846fc8f8,&mut shifts)?;
        if u32::from_le_bytes(constant)!=0x3b808081 || u64::from_le_bytes(shifts)!=0x800000010{return None;}
        read(bus,regs,coefficients,&mut m)?;
        if !self.tint.select(&m){return None;}
        self.rows.resize(len as usize*4,0);
        read(bus,regs,src,&mut self.rows)?;
        let n=self.rows.chunks_exact(4).rposition(|p| p[3]!=0).unwrap_or(len as usize-1);
        if n<2{return None;}
        let img=Image{base:dst,pitch:n as u64*4,width:n,height:1};
        destination(bus,regs,&img,&mut self.writes,4)?;
        self.pair.resize((80+4*n).max(8*n),0);
        // Submission includes a blocking readback. Populate the cache
        // with large spans and amortize that wait over subsequent rows.
        let mut gpu=false;
        if self.tint.cooldown!=0 {
            self.tint.cooldown-=1;
        } else if n>=128 {
            for (p,c) in self.pair[..80].chunks_exact_mut(4).zip(self.tint.fixed) {
                p.copy_from_slice(&c.to_le_bytes());
            }
            self.pair[80..80+4*n].copy_from_slice(&self.rows[..4*n]);
            // SAFETY: the pair allocation covers both the input (20
            // coefficients plus n colors) and 2n output words. The
            // original source remains in rows on failure or uncertainty.
            let us=unsafe{blend_over(self.pair.as_mut_ptr(),n,6)} as usize;
            gpu=us!=0;
            self.tint.cooldown=if gpu {us.clamp(256,4096)}else{4096};
        }
        for i in 0..n {
            let p=word(&self.rows,4*i);
            let result=if gpu && word(&self.pair,4*(n+i))==0 {Some(word(&self.pair,4*i))}else{None};
            self.pair[4*i..4*i+4].copy_from_slice(&self.tint.pixel(p,result).to_le_bytes());
        }
        self.commit(bus);
        cpu.x[0]+=n as u64*4;
        cpu.x[1]+=n as u64*4;
        cpu.x[2]-=n as u64;
        if gpu {GPU.fetch_add(1,Ordering::Relaxed);} else {LOCAL.fetch_add(1,Ordering::Relaxed);}
        Some(())
    }

