    // MOV X22, X0 has just copied the destination. The loop calls a
    // separate leaf for each pixel, staging one word at SP+4. Validate
    // both executable mappings and the exact code before replacing calls.
    fn luma_row(
        &mut self,
        cpu:&mut Cpu,
        bus:&mut MmuBus<impl SysPhys>,
        regs:&TranslationRegs,
    )->Option<()> {
        let [count,src,bg,dst]=cpu.x[19..23].try_into().ok()?;
        if !(8..=256).contains(&count)
            || cpu.x[..4] != [dst,bg,src,count]
            || (dst|bg|src)&3!=0
            || [dst,bg,src,cpu.sp].into_iter().any(|a| a >= (1<<48)-1024)
        {
            return None;
        }
        let translate=|bus:&mut MmuBus<_>, va, access|bus.translate(regs,va,AccessReq{access,el:0,aligned:true}).ok();
        let mut code=[0;2];
        for (page,pc) in code.iter_mut().zip([QC_LUMA,LUMA_LEAF]) {
            // Both signatures are contained in a single 4 KiB page.
            let pa=translate(bus,pc,Access::Fetch)?;
            if translate(bus,pc,Access::Read)?!=pa || !self.qualified(bus,regs,pc) {
                return None;
            }
            *page=pa>>12;
        }
        let scratch=translate(bus,cpu.sp+4,Access::Write)?;
        if translate(bus,cpu.sp+4,Access::Read)?!=scratch
            || code.contains(&(scratch>>12)) || bus.phys.is_watched(scratch>>12)
            || bus.phys.write_trapped(scratch>>12) || !bus.phys.ram_prepare(scratch,4) {
            return None;
        }
        // Keep one pixel on ARM. Check the entire input span, including
        // that final pixel, against both the writes and the scratch word.
        let n=count as usize-1;
        let bytes=4*n;
        let img=Image {base:dst,pitch:bytes as u64,width:n,height:1};
        destination(bus, regs,&img,&mut self.writes,4)?;
        let overlaps_scratch=|pa:u64,len:usize|pa<scratch+4&&scratch<pa+len as u64;
        if self.writes.iter().any(|&(pa,len)|overlaps_scratch(pa,len)||code.contains(&(pa>>12))){
            return None;
        }
        let mut load=|mut va:u64,mut out:&mut[u8]| -> Option<()>{
            let in_place=va==dst;
            let mut part=0;
            while !out.is_empty(){
                let len=out.len().min(4096-(va as usize&4095));
                let pa=translate(bus,va,Access::Read)?;
                if overlaps_scratch(pa,len)
                    || in_place && self.writes.get(part).is_some_and(|w|w.0!=pa)
                    || self.writes.iter().enumerate().any(|(i,&(p,l))|(!in_place||i!=part)&&pa<p+l as u64&&p<pa+len as u64)
                    || !bus.read_phys_ram(pa,&mut out[..len]) {
                    return None;
                }
                va+=len as u64;
                out=&mut out[len..];
                part+=1;
            }
            Some(())
        };
        self.pair.resize(bytes+4,0);
        self.rows.resize(bytes+4,0);
        load(bg,&mut self.pair)?;
        load(src,&mut self.rows)?;
        let (table,gpu)=luma_table();
        let last=bytes-4;
        let blue=self.pair[last];
        let mut result=(0,0,0);
        for i in (0..bytes).step_by(4){
            result=crate::composite::luma_pixel(word(&self.pair,i),word(&self.rows,i),table);
            self.pair[i..i+4].copy_from_slice(&result.0.to_le_bytes());
        }
        // Recreate the final translated call's stack slot, volatile
        // registers and flags at the taken B.NE, before the last pixel.
        bus.phys.ram_write(scratch,&result.0.to_le_bytes()).expect("preflighted stack word");
        self.commit(bus);
        cpu.x[0]=cpu.sp+4;
        cpu.x[1]=u64::from(word(&self.rows,last));
        cpu.x[8..15].copy_from_slice(&[u64::from(result.0),u64::from(result.1),result.2,u64::from(blue)*19,54,183,19]);
        cpu.x[19]=1;
        for ptr in &mut cpu.x[20..23]{*ptr+=bytes as u64;}
        cpu.x[30]=QC_LUMA+24;
        cpu.nzcv=1<<29; // SUBS X19, X19, #1 with X19 = 2
        if *gpu { &LUMA_GPU } else { &LUMA_LOCAL }.fetch_add(n as u32,Ordering::Relaxed);
        LOCAL.fetch_add(1,Ordering::Relaxed);
        Some(())
    }
