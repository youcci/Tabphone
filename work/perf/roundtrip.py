from pathlib import Path
import time,os,sys,subprocess,re
for cfg in sys.argv[1:]:
 profile,label,state,*opts=cfg.split(',')
 log=Path('perf/'+label+'.log')
 action=Path('perf/'+label+'-action')
 def trigger(value):
  temp=action.with_suffix('.next')
  temp.write_text(value)
  temp.rename(action)
 with log.open('w') as stream:
  child=subprocess.Popen(['node','latency.mjs',profile,label,'perf/'+state+'.tps'],stdout=stream,stderr=subprocess.STDOUT)
  start=time.time()
  phase='launch'
  while child.poll() is None:
   time.sleep(.25)
   data=log.read_text()
   if time.time()-start>200:
    trigger('quit')
    break
   frames=[l for l in data.splitlines() if ' FRAME ' in l]
   if not frames:continue
   f=frames[-1].split()
   if len(f)<8:continue
   dark,white,red=map(float,f[4:7])
   if phase=='launch' and 86<dark<99 and white>1:
    print(label,'clock',frames[-1],flush=True)
    phase='home'
    if 'once' in opts:trigger('quit');break
    time.sleep(4)
    trigger('up')
   if phase=='home' and dark<4 and white>=15 and red>5:
    print(label,'home',frames[-1],flush=True)
    if 'hold' in opts:
     phase='hold'
     break
    time.sleep(2);trigger('quit');break
  child.wait()
