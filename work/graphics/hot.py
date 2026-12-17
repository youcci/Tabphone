import os,sys,struct,glob,json,collections,bisect,re
cache=open('graphics/maincache','rb').read()
offset,n=struct.unpack_from('<II',cache,0x1c0)
mod={}
for j in range(n):
 off=offset+j*32
 va,_,_,name=struct.unpack_from('<QQQI',cache,off)
 mod[va]=cache[name:cache.index(0,name)].decode().split('/')[-1]
addrs=sorted(mod)
def lib(pc):
 if 0x400000<=pc<0x580000:return 'ikernel'
 if addrs[0]<=pc<addrs[-1]+0x100000:return mod[addrs[bisect.bisect_right(addrs,pc)-1]]
 if pc>>48:return 'Linux'
 return 'other'
if __name__=='__main__':
 for va in addrs:
  if mod[va] in ['QuartzCore','CoreGraphics','vImage','libsystem_platform.dylib','IOMobileFramebuffer','IOKit','IOSurface','libRIP.A.dylib']:print(hex(va),mod[va])
 hits,libs=collections.Counter(),collections.Counter()
 for f in glob.glob('perf/gprof-?.json'):
  for item in json.load(open(f))['nodes']:
   name=item['callFrame']['functionName']
   m=re.search(r'r[01]_([0-9a-f]+)',name)
   if m:
    pc=int(m[1],16)
    hits[pc]+=item['hitCount']
    libs[lib(pc)]+=item['hitCount']
 print(libs.most_common(16))
 for pc,count in hits.most_common(38): print(hex(pc),lib(pc),count)
