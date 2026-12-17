from pathlib import Path
import json,sys
def sample(folder):
 xs=[json.loads(line) for line in (Path('pulse')/folder/'profile.jsonl').read_text().splitlines() if line.endswith('}')]
 def near(b):return min(xs,key=lambda s:abs(s['steps']/1e9-b))
 a,b=map(near,map(float,sys.argv[1:]))
 d={k:b[k]-a[k] for k in a}
 print(folder,'from/to billion guest steps',round(a['steps']/1e9,1),round(b['steps']/1e9,1),'at',round(a['elapsed']/1000,1),round(b['elapsed']/1000,1))
 print(' '.join(k+'='+str(round(d[k])) for k in 'jitSteps runs resolveHits tlbiPartial jcEvicts lookOne lookCold hostLds hostSts compileMs'.split()))
for folder in ['profile','final']:sample(folder)
