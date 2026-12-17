from pathlib import Path
import statistics,sys
exec(Path('span/account.py').read_text().split('for tag in sys.argv')[0].replace('assert len(r)==3,(action,file,len(r))',''))
def collect(row):
 c=row[24]; w=row[25]; trim=row[26];n=row[29]
 print('calls',n,'installs',c,'all ms',round(w/1e6,1),'trim ms',round(trim/1e6,1))
 parts=[]
 for i in [0,12]:
  calls,steps,samples,base,*v=row[i:i+11]
  b=base/samples
  z=[(r-base)/samples for r in v[:6]]
  ms=[t*calls/1e6 for t in z]
  parts.append(ms)
  print('cold' if i==0 else 'other',calls,'steps',round(steps/calls,1),'base',round(b,1),'samples',samples,'clipped',v[6],'times',*[round(k,1) for k in z])
 total=[sum(vals)for vals in zip(*parts)]
 print('ms sync lookup enter dispatch miss leave',*[round(k,1)for k in total])
 return total
for tag in sys.argv[1:]:
 for name,rows in zip(('Clock','Home'),observations(tag)):
  print(name)
  out=[collect(row) for row in rows]
  if out: print('median',*[round(x,2)for x in stats(out)])
