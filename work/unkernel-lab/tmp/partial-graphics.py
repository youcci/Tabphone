import json,sys,statistics
from pathlib import Path
src=Path('tmp/next-'+sys.argv[1])
a=json.loads((src/'failure.json').read_text())
d={k:a[k] for k in ('homeAt','wallpaper','browser','engine','systemCPUs','clockDivisor','hashes')}
d['finished']=False
d['verifiedMs']={k:a[k] for k in a if k.endswith('Ms') and k!='totalMs' and isinstance(a[k],(int,float))}
d['medianHomeSwipeMs']=statistics.median(a[k+'Ms'] for k in ('return','warmReturn1','warmReturn2','warmReturn3','settingsHome','clockHome1','backHome1'))
d['medianClockReopenMs']=statistics.median(a['warmClock'+str(i)+'Ms'] for i in range(1,5))
d['lastStatus']={k:a['lastStatus'].get(k) for k in ('backend','frames','liveGlass','gpuError','error')}
d['note']='Failure during the continuous drag test. App timings include only earlier verified screens. The post-run input-file check did not run.'
text=json.dumps(d,indent=2,ensure_ascii=False)+'\n'
assert not any(x in text for x in ('/var/', 'http:', '/Users/', '.img'))
print(d['medianHomeSwipeMs'],d['medianClockReopenMs'],d['lastStatus']['gpuError'])
Path('../../outputs/Tabphone-'+sys.argv[2]+'.json').write_text(text)
