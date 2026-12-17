(()=>{
 const {owner,bytes}=traceBoot.current, v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const u=p=>v.getUint32(p,true),w=p=>Number(v.getBigUint64(p,true));
 const fields=(p,n)=>Array.from({length:n},(_,i)=>u(p+i*4));
 const name=p=>new TextDecoder().decode(bytes.subarray(u(p),u(p)+Math.min(96,u(p+4))));
 const obj=id=>{
   const t=owner.objects.get(id);
   if(!t)return null;
   if(t.kind==='pipeline')return [t.kind,t.format,t.fixed,t.fixedBytes,t.uvMatrix,t.sampled,t.lodBias,t.maps,t.siri,t.luma,t.blur,t.brim,t.halfGlass,t.foreground];
   if(t.kind==='texture')return [t.kind,t.format,t.width,t.height,t.type,t.mips,t.samples,t.slices];
   return [t.kind,t.size];
 };
 const constants=p=>Array.from({length:Math.min(u(p+4),128)},(_,i)=>fields(u(p)+40*i,3));
 if(traceBoot.meta.op===525)return {vs:name(40),fs:name(48),v:constants(64),f:constants(72),desc:fields(80,32),target1:fields(168,20),layout:fields(u(80),u(84)*4),attrs:fields(u(88),u(92)*4)};
 if(traceBoot.meta.op===526)return {name:name(32),f:constants(40),desc:fields(48,12)};
 if(traceBoot.meta.op)return fields(0,Math.min(36,bytes.length/4));
 const ops=[];
 for(let i=0;i<bytes.length&&ops.length<230;){
   const code=v.getUint16(i,true),n=u(i+4),values=[];
   for(let p=i+8;p<i+n&&p<i+8+32*8;p+=8){
     const x=w(p);
     values.push(obj(x)|| (x>10000000?fields(p,2):x));
   }
   ops.push([code,...values]); if(!n)break;i+=n;
 }
 return ops;
})()
