from pathlib import Path
for label in ['tally','wide']:
 exec(Path('orbit/second/summary.py').read_text().split('for k,vs in sorted')[0].replace('orbit/second/sample.log','dispatch/'+label+'.log'))
 for (kind,p),vs in sorted(d.items()):
  for n,v in enumerate(vs):
   if p==1:continue
   print(label,kind,p,n,'chain',round(v[29]/1e6,2),'miss',round((v[21]-v[22])/1e6,3),'%',round(100*(v[21]-v[22])/v[29],2),'entry',round(100*v[12]/v[11],1))
