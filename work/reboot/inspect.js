(()=>{
 const {owner,bytes}=traceBoot.current, v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const u=p=>v.getUint32(p,true),w=p=>Number(v.getBigUint64(p,true));
 const fields=(p,n)=>Array.from({length:n},(_,i)=>u(p+i*4));
 const name=p=>new TextDecoder().decode(bytes.subarray(u(p),u(p)+Math.min(96,u(p+4))));
 const obj=id=>{
   const t=owner.objects.get(id);
   if(!t)return null;
   if(t.kind==='compute')return ['compute',t.tile,t.limit];
   if(t.kind==='pipeline')return [id%2**40,t.slot,+!!t.readMask,+!!t.fetchColor,t.fixedBytes,t.brim,t.blur];
   if(t.kind==='texture')return [t.kind,t.format,t.width,t.height,t.type,t.mips,t.samples,t.slices];
   return [t.kind,t.size];
 };
 const constants=p=>Array.from({length:Math.min(u(p+4),128)},(_,i)=>fields(u(p)+40*i,3));
 if(traceBoot.meta.op===525)return {vs:name(40),fs:name(48),v:constants(64),f:constants(72),desc:fields(80,32),target1:fields(168,20),layout:fields(u(80),u(84)*4),attrs:fields(u(88),u(92)*4)};
 if(traceBoot.meta.op===526)return {name:name(32),f:constants(40),desc:fields(48,12)};
 if(traceBoot.meta.op===519){
   const h=owner.objects.get(w(40));
   return {id:w(16),heap:w(40),length:h?.length,shared:h?.shared,type:h?.type,at:w(48),desc:fields(56,12),
     alloc:owner.allocated,items:Array.from(owner.objects).filter(([id,o])=>h&&o.placement?.heap===h).map(([id,t])=>[id,t.placement.offset,t.placement.end,t.format,t.width,t.height,t.mips,t.size])};
 }
 if(traceBoot.meta.op)return fields(0,Math.min(36,bytes.length/4));
 const ops=[];
 for(let i=0;i<bytes.length&&ops.length<4096;){
   const code=v.getUint16(i,true),n=u(i+4),values=[];
   for(let p=i+8;p<i+n&&p<i+8+32*8;p+=8){
     const x=w(p);
     values.push((code===8192||code===8197||code===4096||code===4099||code===8195||code===1?obj(x):null)|| (x>10000000?fields(p,2):x));
   }
   ops.push([code,...values]); if(!n)break;i+=n;
 }
 let pipe,pass=-1;const list=[];
 for(const a of ops){
  if(a[0]===1)pass++;
  if(a[0]===4096)pipe=a[1];
  if(a[0]>=4102&&a[0]<=4108&&(pipe[1]||pipe[2]||pipe[3]))list.push([pass,...pipe.slice(0,5),a[0],...a.slice(1,5)]);
 }
 return list.filter(a=>a[6]===4104);
})()
