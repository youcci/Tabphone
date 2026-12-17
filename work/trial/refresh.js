(()=>{
 const {owner}=traceBoot.current;
 const prev=traceBoot.resume;
 traceBoot.resume=async impl=>{
   try{
     if(!impl)return;
     const o=Object.create(owner);
     o.compiler=impl.wasm;
     o.objects=new Map(owner.objects);
     o.log=()=>{};
     for(const t of o.objects.values())if(t.kind==='library')t.entries?.clear();
     let n=0,f=0;
     for(const [id,t] of owner.objects){
       const args=traceBoot.creations.get(t);
       if(!(args&&(t.fixed&&t.sampled||t.secondSampler||t.blur&&t.blur<94||t.maps===78)))continue;
       o.objects.delete(id);
       await impl.next.prototype.control.apply(o,args);
       const result=o.objects.get(id);
       if(result){owner.objects.set(id,result);n++;}else f++;
     }
     owner.log('Refreshed pipelines '+n+' failed '+f);
   }finally{prev(impl);}
 };
 return owner.objects.size;
})()
