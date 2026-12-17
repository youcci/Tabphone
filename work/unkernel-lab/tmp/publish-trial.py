from pathlib import Path
import json,sys,subprocess
out=Path('../../outputs')
for arg in sys.argv[1:]:
 d,slug=arg.split(':')
 root=Path('tmp/next-'+d)
 results=json.loads((root/'times.json').read_text())
 assert results['inputsUnchanged'] and (root/'timeline.json').is_file() and results['clockDivisor']==1
 combined={'options':{k:v for k,v in results.items() if k not in ('framesMs','inputMs')}}
 for key,script,file in [('measurement','report.mjs','perf'),('timing','report-timeline.mjs','report'),('cpu','report-activity.mjs','activity')]:
  if key=='cpu' and not results.get('activity'):continue
  content=subprocess.check_output(['node',script,str(root)])
  data=json.loads(content)
  (root/(file+'.json')).write_bytes(content)
  combined[key]=data
 safe=json.dumps(combined,indent=2,ensure_ascii=False)+'\n'
 assert not any(word in safe for word in ['/Users/','/var/folders','rootfs.img','data.img','http://'])
 target=out/('Tabphone-'+slug+'.json')
 target.write_text(safe)
 print(target.name,len(safe))
