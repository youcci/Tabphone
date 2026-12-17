from pathlib import Path
import sys
for name in sys.argv[1:]:
 rows=Path('milestone/'+name+'.log').read_text().splitlines()
 phase=0
 span=[]
 frames=[]
 for line in rows:
  if line.startswith(('Launch 1','Input handoff swipe')):
   phase+=1
   frames=[]
   span=[]
  elif line.startswith('DRAW '):
   fields=line.split()
   if fields[2]!=('collapse' if phase==2 else 'expand'):continue
   frames.append((float(fields[1]),fields[-1]))
  elif line.startswith('SURF ') and phase:
   near=line.split()
   span.append([int(near[1]),int(near[1])-int(near[3])])
  elif 'frame candidate' in line:
   end,start=span[-1]
   if not frames:
    print(name,phase,(end-start)/1000,'no animation');continue
   n=len(set(h for t,h in frames))
   dt=frames[-1][0]-frames[0][0]
   gap=max([0]+[v[0]-u[0]for u,v in zip(frames,frames[1:])])
   print(name,phase,'end',(end-start)/1000,'first',round((frames[0][0]-start)/1e3,2),'last',round((frames[-1][0]-start)/1e3,2),'draws',n,'duration',round(dt/1000,3),'fps',round((n-1)*1000/dt,1) if dt else 0,'gap',round(gap,1),'swaps',len(span))
