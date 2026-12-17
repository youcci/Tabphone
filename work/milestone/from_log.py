from mod import *
import json
for t,v in updates('ms-mod'):
 if v[0]==LAYER: continue
 if v[0]==WR:
  k=key(v)
  if k not in [573,604,84,753] or v[6]!=v[4] or v[5]&1==0 or v[7]&0x100 or v[9]>>32 or not v[9]&1:continue
  r=raw(v)[:min(4,v[4])]+[0]*4
  a=[3,v[1],v[3],k,*r[:4]]
 else:
  r=rect(v)
  a=[1 if v[0]==ADD else 2,v[1],v[3],v[4],*r[:2],*r[-2:]]
 print(json.dumps([t]+a))
