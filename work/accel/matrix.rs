    // Core Image's in-place, 128 x 128 tiled RGBAh matrix worker. Each
    // pixel starts at a four-channel bias and accumulates four weighted
    // columns, rounding to half after every fused multiply-add.
    fn matrix(
        &mut self,
        cpu:&mut Cpu,
        bus:&mut MmuBus<impl SysPhys>,
        regs:&TranslationRegs,
    )->Option<()> {
        if cpu.fpcr!=0 || cpu.x[30]!=0x1aef8bfcc || !qualified(bus,regs,CI_MATRIX){return None;}
        let mut job=[0;32];
        read(bus,regs,cpu.x[0],&mut job)?;
        let (ctx,width,height,columns)=(wide(&job,0),wide(&job,8),wide(&job,16),wide(&job,24));
        // The first LDP has executed. Require agreement with both loads.
        if cpu.x[13]!=height || cpu.x[8]!=columns || columns==0 ||
            width>16384 || height>4096 || columns!=width.div_ceil(128) ||
            cpu.x[1]>=columns*height.div_ceil(128) {return None;}
        let mut context=[0;16];
        read(bus,regs,ctx,&mut context)?;
        let (src,coefficients)=(wide(&context,0),wide(&context,8));
        let full=Image::descriptor(bus,regs,src,8)?;
        if full.width as u64!=width || full.height as u64!=height {return None;}
        let x=cpu.x[1]%columns*128;
        let y=cpu.x[1]/columns*128;
        let tile=Image{
            base:full.base+y*full.pitch+x*8,
            pitch:full.pitch,
            width:(width-x).min(128) as usize,
            height:(height-y).min(128) as usize,
        };
        let n=tile.width*tile.height;
        let end=tile.base+tile.pitch*(tile.height-1) as u64+8*tile.width as u64;
        for (addr,len) in [(cpu.x[0],32),(ctx,16),(src,32),(coefficients,40)] {
            if addr==0 || addr<end && addr.checked_add(len)?>tile.base {return None;}
        }
        let bytes=8*n;
        self.pair.resize((40+bytes).max(12*n),0);
        read(bus,regs,coefficients,&mut self.pair[..40])?;
        for (i,row) in self.pair[40..40+bytes].chunks_exact_mut(tile.width*8).enumerate() {
            read(bus,regs,tile.base+tile.pitch*i as u64,row)?;
        }
        if self.pair[..40+bytes].chunks_exact(2).any(|p| p[1]&0x7c==0x7c) {return None;}
        destination(bus,regs,&tile,&mut self.writes,8)?;
        let last=wide(&self.pair,40+bytes-8);
        let col2=wide(&self.pair,16);
        let col3=wide(&self.pair,24);
        // SAFETY: pair has room for both inputs and results. The existing
        // bridge copies it synchronously. A failed operation does not
        // modify the CPU or image, so execution can resume after the LDP.
        if unsafe{blend_over(self.pair.as_mut_ptr(),n,5)}==0 {return None;}
        let flags=self.pair[bytes..12*n].chunks_exact(4).fold(0,|f,b|f|word(b,0));
        if flags & !0x18 !=0 {return None;}
        self.commit(bus);
        // Reproduce the worker's final iteration, including register
        // aliases and the final row comparison, before returning.
        let bottom=y+tile.height as u64;
        cpu.x[0]=coefficients;
        cpu.x[8..=17].copy_from_slice(&[
            width,tile.width as u64,bottom,bottom,x,ctx,src,
            end-8*tile.width as u64,tile.width as u64,0
        ]);
        cpu.v[..4].copy_from_slice(&[last as u128,col2 as u128,col3 as u128,wide(&self.pair,bytes-8) as u128]);
        cpu.set_flags(false,true,true,false);
        cpu.fpsr|=flags;
        cpu.pc=cpu.x[30];
        GPU.fetch_add(1,Ordering::Relaxed);
        Some(())
    }
