from pathlib import Path
src=Path('app/check-siri.mjs').read_text()
s='''// Browser-side VectorKit draws using libraries on the attached disk.
'''+src[src.index('import '):src.index('    const bytes=await')].replace('siriLibrary','vectorLibrary,alloyLibrary')
s+='''    const file=document.querySelector('#picker').files[0];
    const vector=await vectorLibrary(file),alloy=await alloyLibrary(file);
'''
s+=src[src.index('    const wasm'):src.index('    objects.set(1')]
s+="""
    for(const [id,bytes] of [[1,vector],[6,alloy]]){
      objects.set(id,{kind:'library',size:bytes.length,next:bytes.length,bytes});
    }
    const size=[32,32],format='rgba8unorm';
    const tex=()=>({kind:'texture',mips:1,width:32,height:32,bpp:4,glass:true,format,samples:1,slices:1,
      handle:gpu.createTexture({format,size,usage:GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST|
        GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT})});
    const input=tex(),out=tex();
    objects.set(4,out);
    for(const id of [3,7])objects.set(id,{kind:'buffer',size:4096,handle:gpu.createBuffer({
      size:4096,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC|GPUBufferUsage.VERTEX})});
    const get=id=>objects.get(id).handle;
    gpu.queue.writeTexture({texture:input.handle},new Uint32Array(1024).fill(0xff204080),{bytesPerRow:128},size);
    for(const [name,base,constant] of [['Clear','clear'],['Grid','grid',0],['Grid','grid',1],['ImageCopy','imageCopy']]){
      const vs=name+'::'+base+'_vertex',fs=name+'::'+base+'_fragment';
      const key=name+(constant??''),clear=name==='Clear',grid=name==='Grid',image=name==='ImageCopy';
      const lib=clear?6:1,desc=new Uint8Array(656),v=new DataView(desc.buffer);
      const set=(p,n)=>v.setUint32(p,n,true);
      for(const [p,n] of [[24,lib],[32,lib],[40,496],[44,vs.length],[48,528],[52,fs.length],
        [80,560],[84,1],[88,576],[92,image?2:1],[96,1],[100,1],[112,4],[128,70],[160,15],
        [564,clear?8:16],[568,1],[572,1],[580,grid?31:29]])set(p,n);
      if(image){set(592,1);set(596,29);set(600,8);}
      if(grid){set(64,608);set(68,1);set(608,1);set(612,53);set(616,constant);}
      desc.set(new TextEncoder().encode(vs),496);
      desc.set(new TextEncoder().encode(fs),528);
      objects.delete(2);
      await pipeline(cmd,2,desc,1);
      const pipe=objects.get(2);
      if(!pipe){results[key]=notes.at(-1);continue;}
      gpu.pushErrorScope('validation');
      const data=new Float32Array(1024).fill(1);
      data.set(clear?[-1,-1,3,-1,-1,3]:image?[0,0,0,0,2,0,2,0,0,2,0,2]:[-1,-1,0,1,3,-1,0,1,-1,3,0,1]);
      data.set([1,0,1,1,0.5],64);
      gpu.queue.writeBuffer(get(3),0,data);
      gpu.queue.writeBuffer(get(7),0,new Uint32Array([3,4,0,0,9,10]));
      const encoder=gpu.createCommandEncoder(),scratch=[];
      // A hidden draw must reset its result. A visible draw at a separate
      // offset must set it, including after another hidden draw accumulates.
      for(const accumulate of [0,1]){
        const pass=new DataView(new ArrayBuffer(256));
        for(const [p,n] of [[0,1],[4,16],[152,4],[200,accumulate?1:2],[204,1],[240,7],[248,accumulate]])pass.setUint32(p,n,true);
        const render=new Render(pass,cmd,get,encoder,scratch,()=>{},()=>{});
        for(let i=0;i<5;i++){render.vertex.set(i,[3,256]);render.fragment.set(i,[3,256]);}
        render.vertex.set(0,[3,0]);
        render.textures.set(0,input);render.samplers.set(0,{kind:'sampler',state:gpu.createSampler(),normalized:true});
        render.pipeline=pipe;
        for(const offset of [0,8]){
          render.op(4132,new DataView(new BigUint64Array([1n,BigInt(offset)]).buffer));
          render.scissor=offset&&!accumulate?[0,0,32,32]:[0,0,0,0];
          render.draw(0,3,1,0);
        }
        render.end();
      }
      const read=gpu.createBuffer({size:256,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:out.handle},{buffer:read},[1,1]);
      encoder.copyBufferToBuffer(get(7),0,read,8,24);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();
      results[key]=error?error.message.slice(0,250):'ok';
      if(!error&&!grid){
        await read.mapAsync(GPUMapMode.READ);
        const [pixel,,lo,hi,visible,upper,a,b]=new Uint32Array(read.getMappedRange());
        read.unmap();
        if(pixel!==(image?0xff204080:0xffff00ff))results[key]='wrong color '+pixel.toString(16);
        if(lo||hi||visible!==1||upper||a!==9||b!==10)results[key]='visibility '+[lo,hi,visible,upper,a,b];
      }
      await gpu.queue.onSubmittedWorkDone();
      for(const b of scratch)b.destroy();
      read.destroy();
    }
"""
s+=src[src.index('    gpu.destroy();'):].replace('.length,5);','.length,4);')
Path('app/check-maps.mjs').write_text(s)
