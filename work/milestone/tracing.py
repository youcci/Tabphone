from pathlib import Path
import subprocess as sp,sys
# Keep the release sources intact while testing variants. Build against a copied app.
app=Path('app')
folder=Path('ms-app')
folder.mkdir(exist_ok=True)
for path in app.iterdir():
 if path.is_file():(folder/path.name).write_bytes(path.read_bytes())
src=(app/'worker.mjs').read_text()
for variant in sys.argv[1:]:
 name,speed,threshold,batch=variant.split(',')
 s=src.replace('cpus===1?16:4',f'cpus===1?16:{speed}').replace('threshold:96,batch:24',f'threshold:{threshold},batch:{batch}')
 s=s.replace('  const steps=executed();',"""  if(!self.probed||now>self.probed+5500){
    const j=machine.jitStats();
    if(j){
      const o=Object.entries(j);
      for(let i=0;i<o.length;i+=21)console.log('JIT '+i, JSON.stringify(Object.fromEntries(o.slice(i,i+21))));
    }
    self.probed=now;
  }
  const view=swaps?.vetro_layer_slice?.();
  if(view){
   const list=new BigUint64Array(swaps.memory.buffer,Number((view>>32n)&0xffffffffn),Number(view&0xffffffffn));
   for(let i=0;i<list.length;i+=48)console.log('TRACE '+Math.round(now)+' '+list.slice(i,i+48).map(x=>x).reduce((a,b)=>a+' '+b.toString(16),'').trim());
  }
  const steps=executed();""")
 (folder/'worker.mjs').write_text(s)
 sp.run(['node',str(folder/'build.mjs'),'../perf/'+name+'.html'],check=True)
