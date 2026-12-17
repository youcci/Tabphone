from pathlib import Path
import subprocess as sp,time,statistics
for profile,label,state in [('base','oldmotion','plain'),('ship','motion','hot-tuned')]:
 log=Path('perf/'+label+'.log')
 action=Path('perf/'+label+'-action')
 with log.open('w') as stream:
  child=sp.Popen(['node','latency.mjs',profile,label,'perf/'+state+'.tps','drag'],stdout=stream,stderr=sp.STDOUT)
  start=time.time()
  while child.poll() is None:
   time.sleep(.2)
   data=log.read_text()
   if 'HANDOFF 2 ' in data or time.time()-start>25:
    time.sleep(2);action.write_text('quit');break
  child.wait()
  times=sorted([float(l.split()[3]) for l in log.read_text().splitlines() if 'HANDOFF' in l])
  print(label,len(times),statistics.median(times),times[-2],max(times))
