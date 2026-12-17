from pathlib import Path
import re
s=Path('README.md').read_text()
m=Path('next/checks.log').read_text()
results=re.findall(r'(?:clock|home) frame candidate after ([.0-9]+) s',m)
assert len(results)==2,results
c,h=map(float,results)
gpu=re.search(r'median: ([0-9.]+), p95: ([0-9.]+)',m)
assert gpu
raw=re.findall(r'FRAME [^\\n]+?Δ([0-9.]+) Display connected WebGPU',Path('perf/pairednew.log').read_text())
print(raw)
new=float(raw[-1])
times=f"""Restoring an existing Home Screen takes seconds. Reopening an app and switching back still take tens of seconds. The table shows wall time in seconds for three trials per build on the same Mac. Clock was already suspended in the guest. The app ran entirely in the browser.

| Build | Tap to World Clock | Swipe to Home |
| --- | ---: | ---: |
| Previous | 25.9 | 28.6 |
| Previous | 25.7 | 30.0 |
| Previous, paired run | 25.6 | 34.1 |
| Updated | 23.8 | 29.9 |
| Updated, paired run | 25.1 | {new:.1f} |
| Updated, launcher check | {c:.1f} | {h:.1f} |

The paired runs were consecutive and each used a separate fresh browser. The other runs were taken during development and release validation. The first two updated runs reached their first Home frame in 5.4 and 5.2 seconds. Background load varied. The modest differences in launch time and the overlapping gesture times do not establish a sustained improvement in application latency."""
s=s.replace('\nTIMINGS\n','\n'+times+'\n')
s=s.replace('GPU_TIMINGS',f'On this Mac the median was {float(gpu[1]):.2f} ms and the 95th percentile was {float(gpu[2]):.2f} ms.')
s=s.replace('CPU_TIMINGS','In a separate threaded Chromium test, 262,144 atomic increments followed by a short spin produced the correct counter in both builds. The previous engine ran 737,808 instructions in the JIT and took 96.8 ms. The revised engine ran 999,935 in the JIT and took 8.6 ms. These timings cover one run each. The single-core register loop also verified the vector-base alignment mask and the read-back values of the fault registers.')
assert 'TIMINGS' not in s
Path('README.md').write_text(s)
