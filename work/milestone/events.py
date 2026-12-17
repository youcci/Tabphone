import collections,struct,sys
from pathlib import Path
names={int(l.split()[0],16):l.split()[3] for l in Path('milestone/layer-study/table64.txt').read_text().splitlines()}
def f(v):return round(struct.unpack('d',struct.pack('Q',v))[0],4)
def s(v):return round(struct.unpack('f',struct.pack('I',v&0xffffffff))[0],4)
def read(filename):
 for l in Path('milestone/'+filename+'.log').read_text().splitlines():
  if not l.startswith('TRACE '):continue
  t=int(l.split()[1])
  vals=[int(k,16) for k in l.split()[2:]]
  if len(vals)!=28:continue
  pc,tt,lr,obj,p,q=vals[:6];swap=vals[10]
  yield names.get(pc,hex(pc)),tt,t,obj,p,q,swap,vals
if __name__=='__main__':
 a=list(read(sys.argv[1]))
 groups=collections.Counter(k[1] for k in a)
 print(len(a),'calls',len(groups),'processes')
 print(', '.join('%s %d'%(k.split('::')[-1],n) for k,n in collections.Counter(k[0] for k in a).most_common(24)))
 for tt,n in groups.most_common(5):
  print(hex(tt),n,collections.Counter(k[0] for k in a if k[1]==tt).most_common(3))
