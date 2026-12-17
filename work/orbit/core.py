from pathlib import Path
src=Path('hinge/out.py').read_text().split('  print(kind')[0].replace('hinge/domain.log','orbit/initial.log')
exec(src+'''
  if stage==0:print(kind,'[M steps, K dispatch calls, K interpreted]',[(name,round(v[i]/1e6),round(total[i+8]/1000),round(total[i+16]/1000))for i,name in enumerate(names[:4])])
''')
