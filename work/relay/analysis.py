from pathlib import Path
exec(Path('relay/report.py').read_text().split('for (kind,p),vs')[0].replace('relay/sample.log','relay/study.log'))
names=Path('relay/columns').read_text().split()
for (kind,p),vs in sorted(d.items()):
 if p==1:continue
 for j,row in enumerate(vs):
  s=dict(zip(names,row))
  print(kind,p,j,'M',round(s['executed']*1e-6),'interp%',round((1-s['jit_steps']/s['executed'])*100,1),'loadMB',round(s['bytes']*1e-6,1),'ms',*[round(s[f+'Us']*1e-3)for f in ['compile','adopted','place','share']],*[str(k)+'='+str(s[k]) for k in ['modulesJS','received','adoptedJS','evictions','evicted_modules','look_new','look_cold','look_wait','look_one']])
