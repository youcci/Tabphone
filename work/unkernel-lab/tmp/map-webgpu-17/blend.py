import json,base64,struct
for l in open('g/trace.log'):
 if l.startswith('@VK '):
  vs,fs,data=json.loads(l[4:]); b=base64.b64decode(data)
  print(vs.split('::')[-1],*struct.unpack_from('<9I',b,128))
