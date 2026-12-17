from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-jit/src/sys.rs'
s=p.read_text().replace('pub const VIMAGE_OVER:', 'pub const VIMAGE_EXPAND: u64 = 0x247a7e3b8;\npub const VIMAGE_OVER:').replace('|VIMAGE_OVER))','|VIMAGE_OVER|VIMAGE_EXPAND))')
p.write_text(s)
p=src/'vetro-machine/src/machine/parallel.rs'
p.write_text(p.read_text().replace(' | vetro_jit::sys::VIMAGE_OVER)',' | vetro_jit::sys::VIMAGE_OVER | vetro_jit::sys::VIMAGE_EXPAND)'))
p=src/'vetro-machine/src/panel.rs'
s=p.read_text().replace('if pc==vetro_jit::sys::VIMAGE_OVER {\n        crate::blend::over(cpu,bus);','if matches!(pc,vetro_jit::sys::VIMAGE_OVER|vetro_jit::sys::VIMAGE_EXPAND) {\n        crate::blend::translate(cpu,bus,pc);')
s=s.replace('packet.try_reserve(HEADER+len-packet.len().min(HEADER+len))','packet.try_reserve((HEADER+len).saturating_sub(packet.len()))')
p.write_text(s)
p=src/'vetro-machine/src/blend.rs'
s=p.read_text().replace('one arm64e vImage leaf: 8-bit premultiplied\n//! source-over, alpha last. Only this verified implementation and ABI qualify.', 'two arm64e vImage leaves: premultiplied BGRA8\n//! source-over and planar binary16 to binary32. Check the code and ABI.')
s=s.replace('VIMAGE_OVER,translation_regs','VIMAGE_OVER,VIMAGE_EXPAND,translation_regs')
s=s.replace('fn blend_over(ptr:*mut u8,pixels:usize)->u32;', 'fn blend_over(ptr:*mut u8,pixels:usize,expand:u32)->u32;')
s=s.replace('ptr:u64)->Option<Self>', 'ptr:u64,bpp:u64)->Option<Self>').replace('pitch<width*4','pitch<width*bpp')
s=s.replace('    min_gpu:usize,\n    since_probe:u32,','    min_gpu:[usize;2],\n    since_probe:[u32;2],')
s=s.replace('fn qualified(bus:&mut impl SysBus,regs:&TranslationRegs)->bool{\n    let mut code=[0;0x25c];\n    read(bus,regs,VIMAGE_OVER,&mut code).is_some() &&\n    code.chunks_exact(4)', '''fn qualified(bus:&mut impl SysBus,regs:&TranslationRegs,entry:u64)->bool{
    let (len,hash)=if entry==VIMAGE_OVER{(0x25c,0xc90e7f93d1920673u64)}else{(0xd4,0xd3edcc8c92de8981u64)};
    let mut code=[0;0x25c];
    read(bus,regs,entry,&mut code[..len]).is_some() &&
    code[..len].chunks_exact(4)''').replace(')==0xc90e7f93d1920673',')==hash')
s=s.replace('impl Scratch{','''// Exact conversion, including signed zero and subnormals. Non-finite
// inputs retain the guest implementation and its FP exception behavior.
fn expand_half(pair:&mut [u8],n:usize){
    for i in (0..n).rev(){
        let h=u16::from_le_bytes([pair[2*i],pair[2*i+1]]) as u32;
        let sign=(h&0x8000)<<16;
        let bits=if h&0x7c00==0 {
            (((h&1023) as f32)*(1.0/16777216.0)).to_bits()
        }else{((h&0x7fff)<<13)+0x38000000};
        pair[i*4..i*4+4].copy_from_slice(&(sign|bits).to_le_bytes());
    }
}

impl Scratch{''')
start=s.index('    fn run(&mut self,cpu:')
end=s.index('        let mut offset=0;',start)
s=s[:start]+'''    fn run(&mut self,cpu:&Cpu,bus:&mut MmuBus<impl SysPhys>,regs:&TranslationRegs,entry:u64)->Option<bool>{
        let expand=entry==VIMAGE_EXPAND;
        let op=expand as usize;
        let d=Image::descriptor(bus,regs,cpu.x[if expand{1}else{2}],4)?;
        let n=d.width*d.height;
        if n>LIMIT || d.height as u64!=cpu.x[8] || (expand && d.width as u64!=cpu.x[9]) || !qualified(bus,regs,entry) {return None;}
        destination(bus,regs,&d,&mut self.writes)?;
        let bpp=if expand{2}else{4};
        self.pair.resize(if expand{n*4}else{n*8},0);
        for i in 0..if expand{1}else{2}{
            let src=Image::descriptor(bus,regs,cpu.x[i],bpp as u64)?;
            if src.width<d.width || src.height<d.height || src.overlaps(&d) || (expand && src.base==d.base){return None;}
            let out=&mut self.pair[i*n*bpp..(i+1)*n*bpp];
            if src.pitch==(d.width*bpp) as u64{read(bus,regs,src.base,out)?;}
            else {
                for (y,row) in out.chunks_exact_mut(d.width*bpp).enumerate(){
                    read(bus,regs,src.base+y as u64*src.pitch,row)?;
                }
            }
        }
        if expand && self.pair[..n*2].chunks_exact(2).any(|p|p[1]&0x7c==0x7c){return None;}
        let mut gpu=false;
        if n>=128 && self.min_gpu[op]!=usize::MAX {
            self.since_probe[op]+=1;
            if n>=self.min_gpu[op] || self.since_probe[op]>=8192 {
                self.since_probe[op]=0;
                // With valid premultiplied color, the final add cannot
                // saturate. Use SIMD for malformed input to preserve QC.
                if expand || self.pair[..n*4].chunks_exact(4).all(|p| p[0]<=p[3] && p[1]<=p[3] && p[2]<=p[3]){
                    // SAFETY: the synchronous import has 4*n initialized
                    // bytes for expansion and 8*n for source-over.
                    let micros=unsafe{blend_over(self.pair.as_mut_ptr(),n,op as u32)};
                    gpu=micros!=0;
                    // Budget ~8 ns/pixel of avoided CPU work per GPU round trip.
                    // Periodically remeasure using an actual tile.
                    self.min_gpu[op]=if gpu{(micros as usize).saturating_mul(128).clamp(128,LIMIT)}else{usize::MAX};
                }
            }
        }
        let qc=if gpu{
            GPU.fetch_add(1,Ordering::Relaxed);
            false
        }else{
            SIMD.fetch_add(1,Ordering::Relaxed);
            if expand{
                expand_half(&mut self.pair,n);
                false
            }else{
                let (f,b)=self.pair.split_at_mut(4*n);
                simd(f,b,d.width)
            }
        };
'''+s[end:]
s=s.replace('fn over(cpu:&mut Cpu,bus:&mut MmuBus<impl SysPhys>){','fn translate(cpu:&mut Cpu,bus:&mut MmuBus<impl SysPhys>,entry:u64){').replace('cpu.pc!=VIMAGE_OVER+4','cpu.pc!=entry+4').replace('.run(cpu,bus,&regs)', '.run(cpu,bus,&regs,entry)')
p.write_text(s)
p=Path('app/worker.mjs')
p.write_text(p.read_text().replace("+' Wasm SIMD", "+' Wasm"))
p=Path('Vetro/web/node/blend.mjs')
s=p.read_text().replace('return (ptr,pixels)=>','return (ptr,pixels,expand=0)=>').replace('    const input=new Uint8Array(memory().buffer,ptr>>>0,bytes*2);\n    const pair=new Uint8Array(slot,CONTROL,bytes*2);\n    pair.set(input);','''    const input=new Uint8Array(memory().buffer,ptr>>>0,expand?bytes:bytes*2);
    const pair=new Uint8Array(slot,CONTROL,input.length);
    pair.set(expand?input.subarray(0,bytes/2):input);
    Atomics.store(control,2,expand);''')
p.write_text(s)
p=Path('app/blend.mjs')
s=p.read_text().replace('}`;','''}
// Planar binary16 to binary32. Form the output bits directly, so no
// optional shader-f16 feature or GPU denormal mode is required.
@compute @workgroup_size(128)
fn expand(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&dst)) { return; }
  let h = (pair[id.x / 2u] >> ((id.x & 1u) * 16u)) & 65535u;
  let sign = (h & 32768u) << 16u;
  let normal = ((h & 32767u) << 13u) + 0x38000000u;
  let small = bitcast<u32>(f32(h & 1023u) * (1.0 / 16777216.0));
  dst[id.x] = sign | select(normal, small, (h & 0x7c00u) == 0u);
}`;''')
s=s.replace("this.pipeline=await d.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'over'}});","""this.pipelines=await Promise.all(['over','expand'].map(entryPoint=>
        d.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}})));""")
s=s.replace('const pair=new Uint8Array(slot,CONTROL,8*n);\n      await this.run(c,pair,n);','''const op=Atomics.load(control,2);
      const pair=new Uint8Array(slot,CONTROL,op?4*n:8*n);
      await this.run(c,pair,n,op);''')
s=s.replace('this.onComplete?.(n,performance.now()-start);', 'this.onComplete?.(n,performance.now()-start,op);').replace('async run(c,pair,n){','async run(c,pair,n,op){\n    const pipeline=this.pipelines[op];\n    const srcSize=op?4*Math.ceil(n/2):8*n;').replace('if(c.bound!==bytes){','if(c.bound!==bytes||c.op!==op){\n        c.op=op;').replace('this.pipeline.getBindGroupLayout','pipeline.getBindGroupLayout').replace('resource:{buffer:c.src,size:2*bytes}', 'resource:{buffer:c.src,size:srcSize}').replace('d.queue.writeBuffer(c.src,0,pair);','d.queue.writeBuffer(c.src,0,pair,0,srcSize);').replace('pass.setPipeline(this.pipeline)', 'pass.setPipeline(pipeline)')
p.write_text(s)
p=Path('app/display.mjs')
s=p.read_text().replace('let jobs=0,pixels=0;', 'let blends=0,expanded=0,pixels=0;').replace('slots,n=>{\n      c.dataset.blends=++jobs;\n      c.dataset.blendedPixels=pixels+=n;', 'slots,(n,ms,op)=>{\n      if(op)c.dataset.expansions=++expanded;\n      else c.dataset.blends=++blends;\n      c.dataset.processedPixels=pixels+=n;')
p.write_text(s)
