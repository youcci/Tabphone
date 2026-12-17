from pathlib import Path
import json,re,sys,statistics
root=Path('pulse')
def calc(path):
 xs=[json.loads(line) for line in (path/'profile.jsonl').read_text().splitlines() if line.endswith('}')]
 raw=(path/'cold.log').read_text()
 def near(t):return min(xs,key=lambda s:abs(s['elapsed']/1000-t))
 def sample(start,end):
  a,b=near(start),near(end)
  d={k:b[k]-a[k] for k in a}
  def get(k,k2=''):return d.get(k,d.get(k2,0))
  return { 'span':round(get('elapsed')/1e3,2),'steps':round(get('steps')/1e9,3),
    'jit':round(get('jitSteps')/1e9,3),'hits':round(get('resolveHits')/1e6,3),'resolves':round(get('resolves')/1e6,3),
    'partial':round(get('tlbiPartial')/1e6,3),'cold':round(get('runCold')/1e6,3),
    'compileMs':round(get('compileMs')),'commands':get('submissions','draws'),
    'cmd':round(get('commandMs','cmd')/1e3,2),'upload':round(get('uploadMs','reads')/1e3,2),
    'wait':round(get('waitMs','wait')/1e3,2),'copy':round(get('writebackMs','copy')/1e3,2),
    'recvGB':round(get('receivedBytes','src')/1e9,2),'sentGB':round(get('sentBytes','dst')/1e9,2),
    'reuseGB':round(get('reusedBytes')/1e9,2),'diskMB':round(get('disk')/1e6)}
 out={}
 for name,t,total in re.findall(r'^FOUND (\S+) ([.\d]+) total ([.\d]+)',raw,re.M):
  t,total=float(t),float(total)
  out[name]={'time':t,**sample(total-t,total)}
 out['all']={'time':round(xs[-1]['elapsed']/1e3,2),**sample(0,1e9)}
 return out
for folder in ['profile','settings']:
 if not (root/folder/'profile.jsonl').exists():continue
 data=calc(root/folder)
 (root/folder/'metrics.json').write_text(json.dumps(data,indent=2))
 print(folder,'stage',' '.join(data['all']))
 for k,d in data.items():
  if len(sys.argv)==1 or k in sys.argv[1:]:print(k,' '.join(str(v) for v in d.values()))
