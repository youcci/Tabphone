from pathlib import Path
import sys
sys.path.insert(0,'milestone/layer-study')
from q import lib
src=Path('rhythm/analysis.py').read_text().replace('regions[b]+=dt','regions[b]+=dt\n    raw["lib:"+lib(int(b.split("_")[1],16))]+=dt').replace('show(d,11);show(raw,15);show(regions,6)','show(collections.Counter({k[4:]:v for k,v in raw.items() if k.startswith("lib:")}),13);show(regions,8)')
exec(src)
