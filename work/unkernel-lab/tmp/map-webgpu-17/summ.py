import os,base64,json,sys,struct
from pathlib import Path
src=Path(sys.argv[1])/'trace.log'
seen=set()
with open('variants','w') as f:
 for l in src.read_text().splitlines():
  if not l.startswith('@VK '):
   if l.startswith('@COPY'):print(l[:165])
   continue
  vs,fs,data=json.loads(l[4:]);b=base64.b64decode(data)
  def u(at):return int.from_bytes(b[at:at+4],'little')
  def seq(at,n):return [u(at+i*4) for i in range(n)]
  def rows(at,n):return [seq(u(at)+i*n*4,n) for i in range(u(at+4))]
  vv,ff=[[r[:3] for r in rows(at,10)] for at in (64,72)]
  key=(vs,fs,b[64:]);name=vs.split('::')[-1]
  if key in seen:continue
  seen.add(key)
  idx=len(seen)
  print(idx,name[:-7],','.join('/'.join(str(y) for y in x)for x in rows(88,4)),seq(96,5),u(128),''.join(str(x[0])+':'+str(x[2])+',' for x in vv),'|',''.join(str(x[0])+':'+str(x[2])+',' for x in ff))
  if not name.startswith(('clear','grid','imageCopy')):
   for sn,at in [(vs,64),(fs,72)]:print(idx,sn,b[u(at):u(at)+u(at+4)*40].hex() or '-',file=f)
