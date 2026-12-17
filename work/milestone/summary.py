from events import *
def transforms(name):
 for line in Path('milestone/'+name+'.log').read_text().splitlines():
  if not line.startswith('TRACE '):continue
  t=int(line.split()[1])
  v=[int(x,16) for x in line.split()[2:]]
  if len(v)<93:continue
  pc,tt,layer,anim,swap,path,key=v[:7]
  k=(key&0xffffffff)>>1 if path&1 else key&0xffffffff
  d=f(v[10])
  fields=[]
  for i in [17,36,55,74]:
   ptr,tag,count=v[i:i+3]
   if not ptr:fields.append(None)
   elif ptr==0x1e2258ac0 and tag==64 and count in [1,2,4,16]:
    fields.append([f(v[i+3+j]) for j in range(count) if count!=16 or j in (0,1,4,5,12,13)])
   else:fields.append((hex(ptr),tag,count))
  yield (t,hex(tt),swap,hex(layer),k,s(v[9]),d,f(v[11]),[f(i) for i in v[13:17]],*fields)
if __name__=='__main__':
 a=list(transforms(sys.argv[1]))
 print(len(a),collections.Counter(x[4] for x in a))
 for item in a[:18]:print(*item)
