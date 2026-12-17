from pathlib import Path
import sys
for name in sys.argv[1:]:
 prev=None;start=None;last=None
 for line in Path('milestone/'+name+'.log').read_text().splitlines():
  if line.startswith('Input handoff swipe'): print(name);start=0
  if start is None:continue
  if line.startswith('SURF'):
   _,t,s,d,k=line.split();start=int(t)-int(d);print('frame',round(int(d)/1000,3),s,k)
  if line.startswith('DRAW'):
   x=line.split();t=float(x[1])
   if prev is None or t-prev>80:
    if last:print('last',last)
    print('start',round(t/1000,2),x[2],*[round(float(v),3) for v in x[3:9]])
   last=[round(t/1000,2)]+[round(float(v),3) for v in x[3:9]]
   prev=t
 if last:print('last',last)
