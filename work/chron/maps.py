from pathlib import Path
import sys
sys.path.insert(0,'ahead')
import report
src=Path('milestone/layer-study/q.py').read_text()
exec(src[:src.index('base=next')])
if __name__=='__main__':
 for k,rows in report.parse('ahead/profile.log').items():
  h=sum(rows,collections.Counter())
  who=[0x55435,0x425ac][k[1]]
  pc=collections.Counter()
  for (u,p),v in h.items():
   if u==who:pc[lib(p)]+=v
  print(k,pc.most_common(14))
 print([(hex(addr),l) for addr,l in mod.items() if ('SpringBoard' in l or l=='UIKitCore' or l=='BackBoardServices')][:28])
