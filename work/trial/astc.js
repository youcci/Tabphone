(async()=>{
 const o=traceBoot.owner,proto=Object.getPrototypeOf(o);
 const gpu=traceBoot.astcGPU;
 const shader=gpu.createShaderModule({code:`
 @group(0) @binding(0) var source:texture_2d<f32>;
 @group(0) @binding(1) var dst:texture_storage_2d<rgba8unorm,write>;
 @compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) p:vec3u){
   if(all(p.xy<textureDimensions(source))){textureStore(dst,p.xy,textureLoad(source,p.xy,0));}
 }`});
 const pipe=await gpu.createComputePipelineAsync({layout:'auto',compute:{module:shader,entryPoint:'main'}});
 const old=traceBoot.resume;
 traceBoot.resume=impl=>{
   const ctrl=impl.next.prototype.control;
   impl.next.prototype.control=async function(bytes,...args){
     const u=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
     if(u.getUint32(0,true)===519&&[186,204].includes(u.getUint32(56,true))){
       const main=this.gpu;
       this.gpu=gpu;
       try{
         const r=await ctrl.call(this,bytes,...args);
         const t=this.objects.get(Number(u.getBigUint64(16,true)));
         t.encoded=t.handle;t.format='rgba8unorm';t.allocation.format='rgba8unorm';
         t.handle=main.createTexture({size:[t.width,t.height],format:t.format,usage:7});
         this.log('Diagnostic ASTC device '+t.width+'x'+t.height);
         return r;
       }finally{this.gpu=main;}
     }
     return ctrl.call(this,bytes,...args);
   };
   const ex=impl.next.prototype.execute;
   impl.next.prototype.execute=async function(bytes,...args){
     const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
     for(let i=0;i<bytes.length;){
       const code=v.getUint16(i,true),n=v.getUint32(i+4,true);
       if(code>=12289&&code<=12295)for(const p of [8,16]){
         const tex=this.objects.get(Number(v.getBigUint64(i+p,true)));
         if(tex?.encoded){
           const u=j=>Number(v.getBigUint64(i+8+8*j,true));
           const b=this.objects.get(u(0));
           if(code!==12289||i!==24||bytes.length!==160||!b.at||u(5)!==tex.width||u(6)!==tex.height||u(7)!==1||u(8)||u(9)||u(10)||u(11)||u(12))throw Error('ASTC transfer '+code+' at '+i);
           gpu.pushErrorScope('validation');
           const w=tex.width,h=tex.height,pitch=Math.ceil(w/64)*256;
           const data=await this.memory.read(b.at+u(2),u(4));
           gpu.queue.writeTexture({texture:tex.encoded},data,{bytesPerRow:u(3)},[Math.ceil(w/4)*4,Math.ceil(h/4)*4]);
           const dst=gpu.createTexture({size:[w,h],format:'rgba8unorm',usage:9});
           const out=gpu.createBuffer({size:pitch*h,usage:9});
           const enc=gpu.createCommandEncoder();
           const group=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:tex.encoded.createView()},{binding:1,resource:dst.createView()}]});
           const pass=enc.beginComputePass();pass.setPipeline(pipe);pass.setBindGroup(0,group);pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));pass.end();
           enc.copyTextureToBuffer({texture:dst},{buffer:out,bytesPerRow:pitch},[w,h]);
           gpu.queue.submit([enc.finish()]);
           const err=await gpu.popErrorScope();if(err)throw Error(err.message.slice(0,205));
           await out.mapAsync(1);
           this.gpu.queue.writeTexture({texture:tex.handle},new Uint8Array(out.getMappedRange()),{bytesPerRow:pitch},[w,h]);
           out.unmap();out.destroy();dst.destroy();
           const copy=new Uint8Array(bytes.length-n);copy.set(bytes.subarray(0,i));copy.set(bytes.subarray(i+n),i);
           this.log('Diagnostic ASTC decoded in WebGPU');
           return ex.call(this,copy,...args);
         }
       }
       if(!n)break;i+=n;
     }
     return ex.call(this,bytes,...args);
   };
   old(impl);
 };
 return [...gpu.features];
})()
