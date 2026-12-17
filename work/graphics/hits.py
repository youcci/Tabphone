from hot import *
hits=collections.Counter()
for f in glob.glob('perf/gprof-?.json'):
 for item in json.load(open(f))['nodes']:
  m=re.search(r'r[01]_([0-9a-f]+)',item['callFrame']['functionName'])
  if m: hits[int(m[1],16)]+=item['hitCount']
for libname in ['QuartzCore','CoreGraphics','CoreImage','Accelerate','vImage','libsystem_platform.dylib','AppleJPEG','IOSurface','libRIP.A.dylib']:
 tops=[(pc,n) for pc,n in hits.most_common() if lib(pc)==libname]
 print(libname,sum(n for _,n in tops),','.join('%x:%d'%(pc,n) for pc,n in tops[:10]))
