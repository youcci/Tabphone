from pathlib import Path
import json,sys
xs=[json.loads(line) for line in Path('pulse/profile/profile.jsonl').read_text().splitlines() if line.endswith('}')]
end=float(sys.argv[2]) if len(sys.argv)>2 else 1e5
start=float(sys.argv[1]) if len(sys.argv)>1 else end-30
def near(t):return min(xs,key=lambda s:abs(s['elapsed']/1000-t))
a=near(start if start<end<10000 else xs[-1]['elapsed']/1000-30);b=near(end)
d={k:b[k]-a[k] for k in a}
print('from',round(a['elapsed']/1e3,1),'to',round(b['elapsed']/1e3,1))
for keys in ['steps jitSteps calls runs resolves resolveHits lookups lookNew lookOne lookCold lookWait runOne runCold','jcProbes jcEvicts memoHits lookups evictions evictedModules adopted refused dropped resets compileMs bytes','hostLds hostSts tlbFlushes tlbFills tlbiPartial flushedEntries tlbScanned','serial run mail cmd draws wait enc reads copy src dst disk']:
 print(' '.join(k+'='+str(round(d.get(k,0))) for k in keys.split()))
print(sorted(((int(v),k) for k,v in d.items() if k.startswith(('ld','st')) and k!='steps'),reverse=True)[:8])
