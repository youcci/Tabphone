import os,hashlib,json
with open('checkpoints/Interactive.tps','rb') as f:
 d=json.loads(f.read(4096).split(b'\0')[0]);f.seek(d['bytes'],1)
 for n in d['counts']:
  h=set();z=0
  for i in range(n):
   data=f.read(4100)[4:]
   if not data.strip(b'\0'):z+=1
   h.add(hash(data))
  print(n,len(h),z,(n-len(h))*4096//1048576)
