from pathlib import Path
import subprocess as sp,sys,shutil
folder=Path('stretch-app')
folder.mkdir(exist_ok=True)
for path in Path('app').iterdir():
 if path.is_file():shutil.copyfile(path,folder/path.name)
for args in sys.argv[1:]:
 name,speed,threshold,batch,n,delay,run=args.split(',')
 s=Path('app/worker.mjs').read_text().replace('cpus===1?16:4',f'cpus===1?16:{speed}').replace('threshold:96,batch:24',f'threshold:{threshold},batch:{batch}')
 s=s.replace('active?240000:1400000',f'active?{run}:1400000')
 (folder/'worker.mjs').write_text(s)
 s=Path('app/panel.mjs').read_text().replace('const count=12;',f'const count={n};').replace('delay:.008',f'delay:{delay}')
 (folder/'panel.mjs').write_text(s)
 s=Path('app/motion.mjs').read_text()
 if name=='timings':
  s=s.replace('const id=space', 'const id=space').replace('      if(kind===4){', '''      if(kind===4&&w===320&&h===692||kind===1&&w===320||kind===3&&field===604&&x>30&&y>10||kind===3&&field===753&&x>.1&&x<=1)console.log("TRACE CA",Math.round(now),kind,Math.round(space/4096),modifier,field,...[x,y,w,h].map(v=>v.toFixed(5)));
      if(kind===4){''')
 (folder/'motion.mjs').write_text(s)
 sp.run(['node',str(folder/'build.mjs'),'../stretch/'+name+'.html'],check=True)
