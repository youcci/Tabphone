from pathlib import Path
src=Path('accel/v.py').read_text()
i=src.index(" (folder/'worker.mjs')")
src=src[:i]+""" count=int(name.split('-')[-1])
 t=(app/'panel.mjs').read_text().replace('const count=12;', f'const count={count};').replace('delay:.008',f'delay:{.104/(count+1)}')
 (folder/'panel.mjs').write_text(t)
"""+src[i:]
exec(src)
