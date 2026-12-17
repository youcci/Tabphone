from pathlib import Path
from statistics import median
import re,sys
def get(path):
 text=Path('stretch/'+path+'.log').read_text()
 times=list(map(float,re.findall('frame candidate after ([0-9.]+)',text)))
 steps=list(map(int,re.findall('millionInstructions: ([0-9]+)',text)))
 first=list(map(float,re.findall('first visible layer change in ms ([0-9.]+)',text)))
 last=list(map(float,re.findall('  tailMs: ([0-9.]+)',text)))
 return list(zip(times,steps,first,last))
def estimate(names):
 rows=[]
 for name in names: rows+=get(name)
 for i in [0,1]:
  actions=rows[i::2]
  print(['Clock','Home'][i],len(actions),'samples')
  def stats(x):return [round(k,3) for k in (min(x),median(x),max(x))]
  for label,a in [('seconds',[r[0] for r in actions]),('M instructions',[r[1] for r in actions]),('MIPS',[r[1]/r[0] for r in actions]),('wait for motion',[r[2] for r in actions]),('tail',[r[3] for r in actions]),('motion time',[r[0]*1000-r[2]-r[3] for r in actions])]:
   print(label,*stats(a))
if __name__=='__main__':estimate(sys.argv[1:])
