from pathlib import Path
src=Path('span/report.md').read_text()
assert Path('README.md').read_text()==src
text=Path('cadence2/timing.md').read_text()
src=src.replace('### Previous graphics release',text+'### Previous graphics release')
a=src.index('1. Measure elapsed time at [SpringBoard returns')
b=src.index('2. After geometry arrives',a)
src=src[:a]+'''1. Profile time inside the translated runs that end at [uncompiled return targets](#how-much-time-the-cold-path-takes). Separate compilation, register transfer and memory translation costs. Compare those with a small decoded-instruction cache for short interpreted return paths that preserves fetch validation, invalidation, interrupts and faults. Compiling past every call already failed to improve the full interaction.
'''+src[b:]
Path('README.md').write_text(src)
p=Path('span/Tabphone-performance.md')
s=p.read_text()
a=s.index('1. **Time SpringBoard')
b=s.index('2. **Reduce rendering',a)
s=s[:a]+'''1. **Profile the translated code before each return.** Returns accounted for roughly four out of five cold dispatcher misses before matching geometry. In a separate diagnostic, zero-step cold lookups and intervening interpreter work accounted for about 20% of sampled SpringBoard worker time opening and 18% closing. These are aggregate worker estimates, not wall-time savings. Measure compilation, register transfers and memory translation inside the remaining JIT time. Compare those costs with reusing decoded instructions for the short interpreted paths. Compiling past every call already made launches slower.
'''+s[b:]
s=s.replace('These are aggregate worker estimates, not wall-time savings.', 'Workers overlap, so those estimates cannot be subtracted from the wall time.')
Path('cadence2/Tabphone-performance.md').write_text(s)
