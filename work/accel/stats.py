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
 s=s.replace('  const steps=executed();',"""  console.log("TRACE evaluated,matched,verified,wrong",JSON.stringify(Array.from({length:4},(_,i)=>swaps.vetro_check_insn(i))));
  const steps=executed();""")
 (folder/'worker.mjs').write_text(s)
 sp.run(['node',str(folder/'build.mjs'),'../perf/'+name+'.html'],check=True)
