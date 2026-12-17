from pathlib import Path
src=Path('stretch/phase.py').read_text().replace('for f in glob','pages=collections.Counter();hot=collections.Counter();raw=collections.Counter()\nfor f in glob')
src=src.replace('  d[t//1000000][k]+=dt', '''  if 0<t<2600000 and k!='idle':
   if b.startswith(('r0_','r1_')):
    pages[hex(x>>16<<16)]+=dt
    hot[hex(x)]+=dt
   raw[k]+=dt
  d[t//1000000][k]+=dt''')
exec(src[:src.index("ks='idle")])
print({k:round(100*v/sum(raw.values()),1) for k,v in raw.items()})
print([(k,round(v*100/sum(raw.values()),2)) for k,v in pages.most_common(9)])
print([(k,round(v*100/sum(raw.values()),2)) for k,v in hot.most_common(6)])
