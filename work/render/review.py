import sys
stats={}
for line in open('perf/rct1.log'):
 parts=line.split()
 if len(parts)<5 or parts[1]!='PX':continue
 k=int(parts[2]); r=parts[3]
 values=list(map(int,parts[4].split(',')))
 if r=='stats':stats[k,r]=values
 else:
  for i in range(4):stats[k,i+int(r)]=values[i*14:i*14+14]
for k in range(9):
 if (k,'stats') not in stats:continue
 print(k,stats[k,'stats'])
 if str(k) not in sys.argv:continue
 for j in [0,1,2,3,10,11,12,13]:
  if (k,j) not in stats:continue
  ar=stats[k,j]
  if ar[1]:print(j,*(hex(i) if m in ([0,11,12,13] if k<6 else [0,5,6,7,8,9,10,11,12]) else i-2**32 if i>=2**31 else i for m,i in enumerate(ar)))
