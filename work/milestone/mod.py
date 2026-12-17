from events import *
WR=0x1843af92c
ADD=0x1843c3c04
REMOVE=0x1843fad78
LAYER=0x1843b467c
def updates(filename):
 for l in Path('milestone/'+filename+'.log').read_text().splitlines():
  if not l.startswith('TRACE '):continue
  t=int(l.split()[1])
  v=[int(k,16) for k in l.split()[2:]]
  if len(v)!=48:continue
  yield t,v
def key(v):
 return (v[9]&0xffffffff)>>1 if v[9]&1 else v[10]&0xffffffff
def rect(v):
 return list(map(f,v[26:32]))
def raw(v):
 return list(map(f,v[16:16+2*min(v[4],16)]))
def records(filename):
 bind={}
 tracks=collections.defaultdict(list); layers=collections.defaultdict(list)
 for t,v in updates(filename):
  k=(v[1],v[3])
  if v[0]==ADD:bind[k]=v
  if v[0]==LAYER:layers[v[1],v[4]].append((t,v))
  if v[0]==WR:tracks[k].append((t,v))
 return bind,tracks,layers
if __name__=='__main__':
 vals=list(updates(sys.argv[1]));print('count',len(vals),collections.Counter(hex(v[0]) for t,v in vals))
 print('keys',collections.Counter((key(v),v[4])for t,v in vals if v[0]==WR).most_common(10),'contents',collections.Counter(v[9] for t,v in vals if v[0]==LAYER).most_common(12))
 b,d,l=records(sys.argv[1])
 for k,r in sorted(d.items(),key=lambda i:-len(i[1]))[:10]:
  t,v=r[0]; obj=b.get(k)
  print(len(r),t,hex(k[1]),key(v),rect(obj) if obj else '?',raw(v)[:4],raw(r[-1][1])[:4])
