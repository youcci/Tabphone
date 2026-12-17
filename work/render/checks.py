import sys
a=[s for s in open('perf/'+sys.argv[1]+'.log') if ' CHECK ' in s][-1]
n=list(map(int,a.split('CHECK ')[1].split(',')))
tot=[0]*4
for i,k in enumerate(['RGB horizontal','RGB affine','mask horizontal','mask affine','RGB edge','mask edge','pack']):
 t=n[i*4:i*4+4]
 print(k,n[i+28],t)
 for j,v in enumerate(t):tot[j]+=v
print('Totals',tot)
