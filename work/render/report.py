from pathlib import Path
import sys
sys.path.insert(0,'graphics')
from kernel import *
import collections,bisect,json,re
cache=sp.check_output([debug,'-R','cat <2252948>',image],stderr=sp.DEVNULL)
exec(Path('graphics/hot.py').read_text().split('offset,n=')[1].split("if __name__")[0].join(['offset,n=','']))
def top(label):
 hits,libs=collections.Counter(),collections.Counter()
 for src in Path('perf').glob(label+'-?.json'):
  for item in json.load(open(src))['nodes']:
   m=re.search(r'r[01]_([0-9a-f]+)',item['callFrame']['functionName'])
   if m:
    pc=int(m[1],16)
    hits[pc]+=item['hitCount']
    libs[lib(pc)]+=item['hitCount']
 print(libs.most_common(24))
 for name in ['QuartzCore','CoreGraphics','vImage','libsystem_platform.dylib','IOSurface','libRIP.A.dylib','Accelerate','AppleJPEG','Linux','ikernel']:
  print(name,','.join(f'{pc:x}:{n}' for pc,n in [(k,c) for k,c in hits.most_common() if lib(k)==name][:12]))
if __name__=='__main__':
 for label in sys.argv[1:]:top(label)
