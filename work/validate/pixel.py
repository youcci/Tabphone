from pathlib import Path
src=Path('app/check-mps.mjs').read_text()
s=src[:src.index('    const bytes=await imageLibrary')]+'    const results={},cmd={gpu};\n'+src[src.index('    const size=[64,32]'):src.index('    const pixels=new Uint32Array')]
s=s.replace("resolveDir:fileURLToPath(new URL('.',","resolveDir:fileURLToPath(new URL('../app/',").replace("async()=>{\n    const {Compute","async kernels=>{\n    const {Compute").replace('size:128','size:208').replace('normalized:false','normalized:true')
s+='''    const inputs=[0x40802010,0x80604020,0xff804020];
    const decode=x=>Math.round(128*Math.pow((x/128+0.055)/1.055,2.4));
    const encode=x=>Math.round(255*(1.055*Math.pow(x/255,1/2.4)-0.055));
    const expected=[(128<<24)|(decode(32)<<16)|(decode(16)<<8)|decode(64),inputs[1],(255<<24)|(encode(128)<<16)|(encode(64)<<8)|encode(32)];
    for(let i=0;i<3;i++){
      const bytes=[128,196,164][i];
      const data=new Float32Array(52);
      data[4]=data[9]=data[16]=data[17]=1;data[18]=62;data[19]=30;
      const base=[6,7,5][i];
      data[4*base]=1/64;data[4*base+5]=1/32;
      if(i===0)data.set([0,0,64,32],20);
      else data.set([1,1,+(i===1),+(i===2)],(base+4)*4);
      gpu.queue.writeBuffer(params,0,data);
      const pixels=new Uint32Array(2048).fill(inputs[i]);
      gpu.queue.writeTexture({texture:src.handle},pixels,{bytesPerRow:256},size);
      gpu.queue.writeTexture({texture:dst.handle},pixels.fill(0x55555555),{bytesPerRow:256},size);
      gpu.pushErrorScope('validation');
      const encoder=gpu.createCommandEncoder(),scratch=[];
      const pass=new Compute(new DataView(new ArrayBuffer(0)),cmd,()=>params,encoder,scratch,()=>{},()=>{});
      pass.kernel={uniformBytes:bytes,code:kernels[i],formats:new Map()};
      pass.buffers[0]=[0,0];pass.textures=[dst,src];pass.samplers=[sampler];
      pass.dispatch(63,31);
      encoder.copyTextureToBuffer({texture:dst.handle},{buffer:read,bytesPerRow:256},size);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();if(error)throw Error(error.message);
      await read.mapAsync(GPUMapMode.READ);
      const words=new Uint32Array(read.getMappedRange());
      const want=expected[i]>>>0;
      const mismatch=words.findIndex((v,j)=>v!==(j%64>=62||j>=30*64?0x55555555:want));
      results[i+145]=[mismatch,want.toString(16),words[0].toString(16)];
      read.unmap();for(const b of scratch)b.destroy();
    }
    gpu.destroy();return results;
  },kernels);
  assert.deepEqual(errors,[]);
  console.log(results);
  assert.ok(Object.values(results).every(([i])=>i===-1));
}finally{await browser.close();}
'''
s='''import fs from 'node:fs';
const kernels=fs.readFileSync('validate/core-image.txt','utf8').trim().split('\\n===\\n');
'''+s
Path('validate/test-pixel.mjs').write_text(s)
rs=Path('metal-bridge/src/core_image.rs').read_text()
p=rs[rs.index('const START:'):]
p+='''fn main(){println!("{}{}{}\\n===\\n{}{}{}\\n===\\n{}{}{}",START,CONVERT,END,START,downsample(0,7,"let result=acc/total;"),END,START,downsample(1,5,TO_SRGB),END);}'''
Path('validate/core-image.rs').write_text(p)
