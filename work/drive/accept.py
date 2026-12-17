from pathlib import Path
import re
p=Path('drive/doc.py')
s=p.read_text()
a=s.index("s+=f'''\nAcross")
s=s[:a]+'''instr=[int(k) for x in ['drive-strict','drive-repeat'] for k in re.findall('millionInstructions: ([0-9]+)', name(x))]
assert len(instr)==12
''' +s[a:]
s=s.replace("### Effect of the ARM64 changes","""### Remaining work

Across these six cycles, the median estimates were {median(instr[::2])/1000:.2f} billion guest instructions to reopen Clock and {median(instr[1::2])/1000:.2f} billion to return Home. The counters cover all four cores and background work, sampled every half second. With the same instruction counts, the time targets would require aggregate throughputs above {median(instr[::2])/2000:.2f} and {median(instr[1::2])/1000:.2f} billion instructions per second respectively. These are estimates based on this workload. Reducing the number of instructions required for a frame can reduce the throughput requirement.

The first priority is the path from touch delivery through backboardd and SpringBoard to the first Core Animation change. Measure the guest work and synchronization delays in that interval separately from the later software rendering. A second priority is the gap between the last interpolated layer and the actual app image. Advancing an animation alone cannot deliver an interactive app. The release includes the raw timing test in `app/measure.mjs`.

### Effect of the ARM64 changes""")
s=s.replace("Path('README.md').write_text(old)","Path('README.md').write_text(old.replace('Modified 14 December 2026.', 'Modified 15 December 2026.'))")
p.write_text(s)
