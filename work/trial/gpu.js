(async()=>{
 const o=traceBoot.owner,proto=Object.getPrototypeOf(o);
 const a=await navigator.gpu.requestAdapter();
 const gpu=traceBoot.astcGPU=await a.requestDevice({requiredFeatures:['texture-compression-astc','texture-compression-unaligned']});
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
         if(tex?.encoded)throw Error('ASTC transfer '+code+' at '+i);
       }
       if(!n)break;i+=n;
     }
     return ex.call(this,bytes,...args);
   };
   old(impl);
 };
 return [...gpu.features];
})()
