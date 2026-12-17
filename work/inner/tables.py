from pathlib import Path
from statistics import median
import re,sys
def trace(tag):
 files=list(Path('smooth').glob(tag+'*.log'))
 s=''.join(f.read_text()for f in files)
 def stats(p):return list(map(float,re.findall(p+r'([.0-9]+)',s)))
 def med(x):return [median(x[i::2]) for i in [0,1]]
 gap=stats('  maxGapMs: ')
 fps=stats('  fps: ')
 assert len(gap)==len(fps) and len(fps)==len(files)*6
 return med(stats('frame candidate after '))+med(stats('first visible layer change in ms '))+[max(gap),sum(f>=60 and g<=25 for f,g in zip(fps,gap))]
def experiments():
 s="""### Compute scheduling and guest time

Two diagnostic sessions per configuration logged animation callbacks and geometry messages during three round trips. The engine already included the two-way data probes and shared merge table. In the experimental build a separate browser worker ran WebGPU compute on another device queue. The display kept its original queue. Both paths handled real guest input and output on the same host.

| Compute queue | Clock | Home | Opening response | Closing response | Longest gap | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
"""
 for k,label in [('smooth-trace','Display'),('dedicated-trace','Separate worker')]:
  c,h,o,r,g,n=trace(k)
  s+=f'| {label} | {c:.3f} s | {h:.3f} s | {o:.0f} ms | {r:.0f} ms | {g:.1f} ms | {n} of 12 |\n'
 s+="""
The separate worker shortened the largest measured gap. The median Clock time rose, and the number of animations passing both frame checks stayed the same. The release keeps the display queue. Three additional sessions each measured three round trips with 1, 2 or 8 instructions per core per 10 ns of guest time. Median Clock times ranged from 4.78 to 5.33 seconds and median Home times from 3.40 to 3.65 seconds. None met the target. Some of these runs overlapped a local build, so the results do not establish which setting is fastest. The release retains 4 for the interactive guest.

"""
 return s
if __name__=='__main__':print(experiments())
