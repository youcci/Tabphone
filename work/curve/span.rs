    fn distance_row(&mut self,cpu:&mut Cpu,bus:&mut MmuBus<impl SysPhys>,regs:&TranslationRegs)->Option<()> {
        let count=cpu.x[1];
        let addr=cpu.x[2];
        if !(16..=512).contains(&count) || addr&3!=0 || addr>= (1<<48)-2048 ||
            cpu.sp>=(1<<48)-176 || cpu.sp&4095>4096-112 ||
            !self.qualified(bus,regs,QC_DISTANCE){return None}
        let mut frame=[0;104];
        read(bus,regs,cpu.sp,&mut frame)?;
        let shape=crate::shape::Shape::from_guest(cpu,&frame)?;
        // The last guest iteration rewrites both temporary stack bytes.
        // Confirm that earlier writes cannot fault or alias the output.
        let scratch=bus.translate(regs,cpu.sp+110,AccessReq{access:Access::Write,el:0,aligned:false}).ok()?;
        if bus.phys.is_watched(scratch>>12) || bus.phys.write_trapped(scratch>>12)
            || !bus.phys.ram_prepare(scratch,2){return None}
        let n=count as usize-1;
        let img=Image{base:addr,pitch:4*n as u64,width:n,height:1};
        destination(bus,regs,&img,&mut self.writes,4)?;
        let frame_base=scratch-110;
        if self.writes.iter().any(|&(pa,len)|pa<frame_base+112 && frame_base<pa+len as u64){return None}
        self.pair.resize(n*4,0);
        let (end,reused)=self.distance.render(shape,cpu.v[3] as u64,&mut self.pair)?;
        self.commit(bus);
        // Keep the last iteration on ARM for the final condition codes,
        // scratch registers, temporary stack stores and return sequence.
        cpu.x[1]=1;
        cpu.x[2]+=4*n as u64;
        cpu.v[3]=u128::from(end);
        DISTANCE_PIXELS.fetch_add(n as u32,Ordering::Relaxed);
        if reused{DISTANCE_REUSED.fetch_add(n as u32,Ordering::Relaxed);}
        LOCAL.fetch_add(1,Ordering::Relaxed);
        Some(())
    }
