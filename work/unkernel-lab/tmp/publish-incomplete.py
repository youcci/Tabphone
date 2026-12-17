from pathlib import Path
import json,sys
label,target=sys.argv[1:]
d=Path('tmp/next-'+label)
f=json.loads((d/'failure.json').read_text())
t=json.loads((d/'failure-timeline.json').read_text())
r=json.loads((d/'telemetry.jsonl').read_text().splitlines()[-1])
a=t['actions'][-1]
packets=t['input'][a['packet']:]
frames=t['frames'][a['frame']:]
assert a['control']=='swipe' and packets[0]['phase']==0 and packets[-1]['phase']==2
keys=('name','engine','combinedCompletions','reduced','wallpaper','homeAt','fullAt','clockMs','settingsMs','warmSettings1Ms','panelMs','dismissMs','returnMs','clockHome1Ms','settingsHomeMs','lastStatus','reason')
row=dict(result='incomplete',**{k:f[k] for k in keys if k in f},browser=f['browser'],kernel=f['hashes']['unkernel-system'],kit=f['hashes']['kit'])
row.update(reopensMs=[f[k] for k in f if k.startswith('warmClock')],returnsMs=[f[k] for k in f if k.startswith('warmReturn')])
row.update(lastSwipe=dict(packets=len(packets),releaseMs=round(packets[-1]['ended']-a['at'],2),followingFrames=len(frames),
 homeMatches=sum(x['match']==1 for x in frames),followingUpdateMs=[round(x['received']-a['at']) for x in frames][:16]))
row['finalSample']=dict(sampleMs=round(r['ms']),frames=r.get('frames'),submissions=r['gpu']['submissions'],combined=r['gpu'].get('combinedCompletions'),wakes=r['gpu'].get('combinedWakes'),relay=r['relay'])
result=json.dumps(row,indent=2)+'\n'
assert not any(w in result for w in ['/Users/','/var/folders/','data.img','rootfs.img','http://'])
(Path('../../outputs')/('Tabphone-'+target+'.json')).write_text(result)
print(row['lastSwipe'],row['finalSample']['combined'],row['finalSample']['wakes'])
