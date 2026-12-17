from pathlib import Path
import collections,json,statistics,sys
def parse(src):
 d={}
 for line in Path(src).read_text().splitlines():
  if not line.startswith('SAMPLE '):continue
  _,kind,stage,hist=line.split(' ')
  k=(kind,int(stage))
  h=collections.Counter()
  for kk,v in json.loads(hist).items():
   n=int(kk,16)
   h[n>>44,n&((1<<44)-1)]+=v
  d.setdefault(k,[]).append(h)
 return d
def phase(rows,who):
 h=sum(rows,collections.Counter())
 print('TOTAL',sum(h.values()),'samples')
 ix=collections.Counter()
 pc=collections.Counter()
 for (u,p),v in h.items():
  ix[u]+=v
  if u==who:pc[p]+=v
 print('Address spaces',[(hex(k),v)for k,v in ix.most_common(5)])
 for shift in (0,12,16,20):
  c=collections.Counter()
  for p,v in pc.items():c[p>>shift<<shift]+=v
  denom=sum(c.values())
  print(shift,'unique',len(c),'top',[(hex(k),round(v*100/denom,1))for k,v in c.most_common(8)])
if __name__=='__main__':
 for k,rows in parse('ahead/profile.log').items():
  print(*k,len(rows))
  phase(rows,[0x55435,0x425ac][k[1]])
