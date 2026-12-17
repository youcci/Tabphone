from pathlib import Path
import re,sys
from statistics import median
for name in sys.argv[1:]:
 files=list(Path('smooth').glob(name+'*.log'))
 s=''.join(f.read_text()for f in files)
 def stats(p):return list(map(float,re.findall(p+r'([.0-9]+)',s)))
 def med(x):return [round(median(x[i::2]),3) for i in [0,1]]if len(x)>=2 else []
 gap=stats('  maxGapMs: ')
 fps=stats('  fps: ')
 print(name,len(files),len(fps),'endpoint',med(stats('frame candidate after ')),'motion',med(stats('first visible layer change in ms ')),'rate',med(fps),'gap',round(max(gap+[0]),1),'pass',sum(f>=60 and g<=25 for f,g in zip(fps,gap)),'work',med(stats('millionInstructions: ')))
