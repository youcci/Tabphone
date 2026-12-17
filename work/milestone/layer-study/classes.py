from q import *
def pointer(v): return pw(unpack(v,'Q')[0])
def ptrs(name): return [pw(v) for v, in struct.iter_unpack('<Q',read(*sects[name]))]
sel=ptrs('__objc_selrefs');se=set(sel)
def read_class(c):
 ro=pointer(c+32)&~7
 cl=cstr(pointer(ro+24))
 lst=pointer(ro+32)
 if not lst:return
 if lst&1:
  lst-=1
  a,z=sects["__objc_methlist"]
  for j in range(unpack(lst+4,'I')[0]):
   at=lst+8+8*j
   candidate=at+(unpack(at,"q")[0]>>16)
   if a<=candidate<a+z:yield from list_methods(cl,candidate)
  return
 yield from list_methods(cl,lst)
def list_methods(cl,lst):
 n,count=unpack(lst,'2I')
 if not n&0x80000000 or count>10000:print('unsupported',hex(n),cl);return
 for i in range(count):
  at=lst+8+12*i
  name,t,imp=unpack(at,'iii')
  yield cl,at,name,at+8+imp
methods=[m for c in ptrs('__objc_classlist') for d in [c,pointer(c)] for m in read_class(d)]
met=list(set(n for c,a,n,i in methods))
offsets=collections.Counter()
for n in met[:120]:
 for ref in sel:
  if True:offsets[ref-n]+=1
origin=offsets.most_common(1)[0][0]
if __name__=='__main__':print('origins',[(hex(k),v)for k,v in offsets.most_common(5)],len(methods),len(met))
named={}
for c,a,n,i in methods:
 name=cstr(origin+n)
 named[i]=c+'::'+name
 if __name__=='__main__' and c in ('CALayer','CABasicAnimation','CATransaction','CAAnimation','CAMediaTimingFunction') and any(w in name.lower() for w in ['addanimation','transform','duration','commit','position','bounds','function','fromvalue','timing','begin','tovalue']):print(hex(i),named[i])
