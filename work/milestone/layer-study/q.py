from pathlib import Path
import sys
sys.path.insert(0,'graphics')
from kernel import *
import collections,bisect,json,re
cache=sp.check_output([debug,'-R','cat <2252948>',image],stderr=sp.DEVNULL)
exec(Path('graphics/hot.py').read_text().split('offset,n=')[1].split("if __name__")[0].join(['offset,n=','']))
del cache
base=next(k for k in mod if mod[k]=='QuartzCore')
h=read(base,4096)
ncmds,sz=struct.unpack_from('<II',h,16)
h=read(base,32+sz)
cmds={}
sects={}
segs={}
o=32
for i in range(ncmds):
 c,l=struct.unpack_from('<II',h,o)
 cmds[c]=h[o:o+l]
 if c==25:
  name=h[o+8:o+24].split(b'\0')[0].decode()
  addr,size,off,fsize=struct.unpack_from('<4Q',h,o+24)
  segs[name]=(addr,size,off,fsize)
  n=struct.unpack_from('<I',h,o+64)[0]
  for j in range(n):
   z=o+72+j*80
   sname=h[z:z+16].split(b'\0')[0].decode()
   sects[sname]=struct.unpack_from('<QQ',h,z+32)
 o+=l
if __name__=='__main__':
 print('QC',hex(base),ncmds)
 for n,(addr,size,off,fsize) in segs.items():print(n,hex(addr),hex(size),hex(off),hex(fsize))
 print({hex(c):cmds[c].hex() for c in [2,0x26,0x80000033] if c in cmds})
 print('sections',sects.keys())
@lru_cache(maxsize=32)
def spans(i):
 out=[]
 for line in req(f'dump_extents <{i}>').splitlines()[1:]:
  q=re.findall(r'\d+',line)
  if q and q[0]==q[1]:out.append(tuple(map(int,q[4:7])))
 return out
@lru_cache(maxsize=2304)
def page(pc):
 for addr,size,offset,ino in mappings():
  if addr<=pc<addr+size:
   at=offset+pc-addr;block=at//4096
   for a,b,v in spans(ino):
    if a<=block<=b:
     f.seek((v+block-a)*4096);return f.read(4096)
 raise ValueError(hex(pc))
def read(pc,n):
 return b''.join(page(p) for p in range(pc&~4095,pc+n,4096))[pc%4096:pc%4096+n]
def cstr(va): return read(va,500).split(b'\0')[0].decode('utf-8','replace')
link=segs['__LINKEDIT'][0]-segs['__LINKEDIT'][2]
so,sc,to,ts=struct.unpack_from('<4I',cmds[2],8)
symtab=read(link+so,sc*16)
syms=collections.defaultdict(list)
for name,type_,sec,desc,val in struct.iter_unpack('<IBBHQ',symtab):
 if val and base<=val<base+segs['__TEXT'][1]:syms[val].append(cstr(link+to+name))
def uleb(b,i):
  n=0;s=0
  while i<len(b):
   x=b[i];i+=1
   n|=(x&127)<<s
   if x<128:return n,i
   s+=7
  raise ValueError(i)
fo,fs=struct.unpack_from('<II',cmds[0x26],8)
starts=read(link+fo,fs)
fn=[]
p=0;curr=base
while p<len(starts):
 n,p=uleb(starts,p)
 if not n:break
 curr+=n
 fn.append(curr)
def entry(pc):
 return fn[bisect.bisect_right(fn,pc)-1]
def finish(pc): return fn[bisect.bisect_right(fn,pc)]
def logfn(pc):
 a=entry(pc)
 print(hex(pc),hex(a),finish(pc)-a,syms.get(a,'-'))
def hits(label):
 out=collections.Counter()
 for src in Path('perf').glob(label+'-?.json'):
  for item in json.load(open(src))['nodes']:
   m=re.search(r'r[01]_([0-9a-f]+)',item['callFrame']['functionName'])
   if m:
    pc=int(m[1],16)
    if base<=pc<base+segs['__TEXT'][1]:out[entry(pc)]+=item['hitCount']
 return out
if __name__=='__main__':
 print('symbols',len(syms),'functions',len(fn))
 print([(hex(v),s) for v,s in syms.items() if 'CA' in s[0] and 'animat' in s[0].lower()][:10])
 for k,n in hits('rendprof').most_common(22):
  print(n, end=' ');logfn(k)
def unpack(va,fmt): return struct.unpack_from('<'+fmt,read(va,struct.calcsize('<'+fmt)))
def pw(v): return v&0x3ffffffff
def hexd(va,n=8):
 print(hex(va),' '.join(hex(v) for v in unpack(va,str(n)+'Q')))
if __name__=='__main__':
 for n in ('__objc_classlist','__objc_methlist','__objc_methname','__objc_selrefs','__objc_const','__objc_data'):
  a,size=sects[n]; print(n,hex(size),end=' '); hexd(a)
 c=pw(unpack(sects['__objc_classlist'][0],'Q')[0]);print('class');hexd(c)
 ro=pw(unpack(c+32,'Q')[0]);print('ro');hexd(ro)
 print('class name',cstr(pw(unpack(ro+24,'Q')[0])))
 print([s for p,s in syms.items() if s[0]!='<redacted>'][:20])
