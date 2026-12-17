from show import *
import io,contextlib
@lru_cache(maxsize=256)
def stub(loc):
 if loc in named:return named[loc]
 if not (0x188000800<=loc<0x188138000):return ''
 a,b=unpack(loc,'II')
 if a&0x9f00001f!=0x90000001 or b&0xffc003ff != 0x91000021:return ''
 d=((a>>29)&3)|((a>>5)&0x7ffff)<<2
 if d & 0x100000:d-=0x200000
 t=(loc&~4095)+4096*d+((b>>10)&4095)
 if 0x1f5000000<=t<0x1f8000000:return cstr(t)
 return ''
def listing(pc,n):
 x=io.StringIO()
 with contextlib.redirect_stdout(x):
  asm(pc,n)
 for s in x.getvalue().splitlines():
  m=re.search(r' b[l]?\s+#(?:-)?[0-9]+ (0x[0-9a-f]+)',s)
  if m:s+=' '+stub(int(m[1],16))
  yield s
if __name__=='__main__':
 for arg in sys.argv[1:]:
  a=int(arg.split(':')[0],16);n=int(arg.split(':')[1],16)if ':' in arg else finish(a)-a
  print(hex(a),digest(a),n)
  for line in listing(a,n):print(line)
