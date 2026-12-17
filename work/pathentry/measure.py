from pathlib import Path
src=Path('chron/probe.py').read_text().replace('labels={}', 'keys=keys[:10]\nlabels={}').replace("Path('chron/keys').write_text","Path('pathentry/keys').write_text")
exec(src)
exec(Path('chron/watch.py').read_text().replace("Path('chron/timing.mjs')","Path('pathentry/timing.mjs')"))
print('Tracking',len(keys),'event delivery points.')
