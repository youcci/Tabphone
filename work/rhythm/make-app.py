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
 s=s.replace('  const steps=executed();',"""  const packet=swaps?.vetro_steps_by_root();
  if(packet){
    const r=new BigUint64Array(swaps.memory.buffer,Number(BigInt.asUintN(32,packet>>32n)),Number(packet&0xffffffffn));
    for(let j=0;j<r.length;j+=256)console.log('TRACE '+Math.round(now),JSON.stringify(Array.from(r.subarray(j,j+256),Number)));
    const o=Object.entries(machine.jitStats()||{});
    for(let i=0;i<o.length;i+=21)console.log('JIT '+i, JSON.stringify(Object.fromEntries(o.slice(i,i+21))));
  }
  const steps=executed();""")
 (folder/'worker.mjs').write_text(s)
 sp.run(['node',str(folder/'build.mjs'),'../stretch/'+name+'.html'],check=True)
