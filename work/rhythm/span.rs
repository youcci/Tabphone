    // At the last instruction of the prologue QuartzCore has already
    // loaded the transform. Read the actual saved registers and local
    // variables instead of rereading a possibly mutable descriptor.
    fn half_row(
        &mut self,
        cpu:&mut Cpu,
        bus:&mut MmuBus<impl SysPhys>,
        regs:&TranslationRegs,
    )->Option<()> {
        let count = cpu.x[20];
        if !(3..=4096).contains(&count)
            || cpu.x[30]!=0x1845afc8c || cpu.x[1]!=count || cpu.x[19]!=cpu.x[2]
            || cpu.sp < 80 || cpu.sp >= (1<<48)-160 || cpu.x[29]!=cpu.sp+144
            || cpu.fpcr!=0 || cpu.fpsr & 0x18 !=0x18
            || !self.qualified(bus,regs,0x1845a3258)
            || !self.qualified(bus,regs,0x1845ba5c8)
            || !self.qualified(bus,regs,0x1845655cc) {
            return None;
        }
        let mut shifts=[0;8];
        let mut saved=[0;40];
        read(bus,regs,0x1846fcfd8,&mut shifts)?;
        read(bus,regs,cpu.sp,&mut saved)?;
        if wide(&shifts,0)!=0x1000000008
            || word(&saved,4)!=word(&saved,16).wrapping_sub(32768)
            || word(&saved,8)!=word(&saved,20).wrapping_sub(32768) {
            return None;
        }
        let n=count as usize-1;
        let x=Axis::new(cpu.x[25] as u32,word(&saved,0),word(&saved,20),true,n)?;
        let y=Axis::new(cpu.x[27] as u32,word(&saved,12),word(&saved,16),true,n)?;
        let (base,pitch)=(wide(&saved,32),wide(&saved,24));
        let end=base.checked_add(pitch.checked_mul((y.last as u64>>16)+1)?)?;
        let dst=cpu.x[19];
        let stack=cpu.sp-80..cpu.sp+160;
        if (base<stack.end && stack.start<end)
            || (dst<stack.end && stack.start<dst.checked_add(count*4)?) {return None;}
        self.span(bus,regs,(base,pitch),[x,y],dst,n,SAMPLE_HALF)?;
        // Execute the last iteration and the normal epilogue in the guest.
        // This preserves the final SIMD registers, temporary stack stores,
        // comparison flags and authentication sequence.
        cpu.x[19]+=4*n as u64;
        cpu.x[20]=1;
        for (reg,step) in [(25,word(&saved,0)),(27,word(&saved,12))] {
            cpu.x[reg]=u64::from((cpu.x[reg] as u32).wrapping_add(step.wrapping_mul(n as u32)));
        }
        Some(())
    }

    #[allow(clippy::too_many_arguments)]
    fn span(
        &mut self, bus:&mut MmuBus<impl SysPhys>, regs:&TranslationRegs,
        (base,pitch):(u64,u64), [x,y]:[Axis;2], dst:u64, n:usize, op:usize
    )->Option<()> {
        let mask=op==MASK;
        let half=op==SAMPLE_HALF;
        let bpp=if mask{1}else if half{8}else{4};
        let packet=if half{36}else{20};
