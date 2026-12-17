from pathlib import Path
import subprocess,sys
p=Path('app/worker.mjs')
s=p.read_text()
try:
 for args in sys.argv[1:]:
  name,thres,batch=args.split(',')
  p.write_text(s.replace('threshold:96,batch:24',f'threshold:{thres},batch:{batch}'))
  subprocess.run(['python3','turbo/diag.py'],check=True)
  subprocess.run(['node','app/build.mjs','../perf/'+name+'.html'],check=True)
finally:
 p.write_text(s)
