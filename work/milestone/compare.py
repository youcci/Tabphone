from mod import *
b,d,l=records('ms-mod')
for k,vs in d.items():
 if k not in b:continue
 if b[k][4] not in [0xa80991dc0,0xa81f73b40]: continue
 v=vs[0][1]
 print(key(v), hex(k[1]),hex(v[5]),hex(v[6]),hex(v[7]),hex(v[9]),'layer',hex(b[k][4]),rect(b[k]),'i',next((i for i,(t,y) in enumerate(updates('ms-mod')) if y[3]==k[1] and y[0]==ADD),None))
 if key(v)==753:
  for t,v in vs:
   data=raw(v);print(t, v[2],data[0],data[5],data[10],data[15],*(str(row)+'='+str(i) for row,i in enumerate(data) if row not in [0,5,10,15] and i))
