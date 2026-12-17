from pathlib import Path
src=Path('app/check-fixed.mjs').read_text()
s=src[:src.index("    const vs=")].replace("fixed-function variants","downsample and narrow blur programs").replace("export {pipeline}","export {blurFunctions} from './metal-blur.mjs';export {pipeline}")
s+="""
    for(const [i,fs] of ImageTest.blurFunctions.entries()){
      const vs=i<5?'downsample_blur_vert_lph':'std_vert1_lph';
      const desc=new Uint8Array(640),v=new DataView(desc.buffer);
      const set=(p,n)=>v.setUint32(p,n,true);
      for(const [p,n] of [[24,1],[32,1],[40,496],[44,vs.length],[48,528],[52,fs.length],
        [80,560],[84,1],[88,576],[92,4],[96,1],[100,2],[112,4],[128,70],[160,15],
        [564,48],[568,1],[572,1]])set(p,n);
"""
s+=src[src.index('      for(const [i,fmt'):src.index('      // A function mask')]
s+="""
      objects.delete(2);
      await pipeline(cmd,2,desc,1);
      const pipe=objects.get(2);
      if(!pipe){results[fs]=notes.at(-1);continue;}
      // All taps see identical color. The EDR scale should halve RGB and
      // preserve alpha. Fill all weights with the reciprocal tap count.
      const taps=[4,6,16,7,13,4,6,8,10,12,14][i];
      const half=new DataView(contents.buffer);
      for(let j=0;j<8;j++)half.setFloat16(512+64+2*j,1/taps,true);
      half.setFloat16(640,0.5,true);
      gpu.queue.writeBuffer(raw,0,contents);
      gpu.pushErrorScope('validation');
      const encoder=gpu.createCommandEncoder(),scratch=[];
      const pass=new DataView(new ArrayBuffer(240));
      for(const [p,n] of [[0,1],[152,4],[200,2],[204,1]])pass.setUint32(p,n,true);
      const render=new Render(pass,cmd,()=>raw,encoder,scratch,()=>{},()=>{});
      render.pipeline=pipe;
      render.vertex.set(0,[3,0]);render.vertex.set(2,[3,256]);render.vertex.set(3,[3,320]);
      render.fragment.set(1,[3,512]);render.fragment.set(6,[3,640]);render.textures.set(3,input);
      render.samplers.set(0,{kind:'sampler',state:gpu.createSampler(),normalized:true});
      render.draw(0,3,1,0);render.end();
      const read=gpu.createBuffer({size:8192,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:out.handle},{buffer:read,bytesPerRow:256},size);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();
      results[fs]=error?error.message.slice(0,250):'ok';
      if(!error){
        await read.mapAsync(GPUMapMode.READ);
        const pixels=new Uint32Array(read.getMappedRange());
        for(let y=0;y<32;y++)for(const p of pixels.subarray(y*64,y*64+32))
          if(p!==0xff102040)results[fs]='color '+p.toString(16);
        read.unmap();
      }
"""
s+=src[src.index('      await gpu.queue.onSubmittedWorkDone();'):].replace('.length,7);','.length,11);')
Path('app/check-blur.mjs').write_text(s)
