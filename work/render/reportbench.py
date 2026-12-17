from pathlib import Path
import re,statistics
from table import *
oldpx=[];newpx=[];cachepx=[]
gpu=[]
for tag in ['precomp','renderjit']:
 for i in [1,2,3]:
  data=Path(f'render/{tag}{i}.log').read_text()
  assert 'backend: \'WebGPU\'' in data
  pixels=int(re.search(r"processedPixels: '(\d+)'",data).group(1))
  if tag=='precomp':oldpx.append(pixels);continue
  newpx.append(pixels)
  cachepx.append(int(re.search(r'cached draws \((\d+) pixels\)',data).group(1)))
  gpu.append(float(re.search('ms, median (\\S+) p95',data).group(1)))
def show(items):return ', '.join(f'{v:,}' for v in items)
text='''### Browser graphics comparison

These paired tests ran in fresh Chromium processes on the same Apple Silicon Mac. Both versions ran four ARM64 workers and WebGPU at 640 × 1384 with the same private checkpoint. Clock had been opened before the save. The new build ran second, first and second respectively in the three pairs. No tests shared a running guest. The intervals start with the tap or swipe and end with the first matching guest frame after GPU queue completion. The four-second hold before the swipe is excluded.

| Pair | Prior Clock | Prior Home | New Clock | New Home |
| --- | ---: | ---: | ---: | ---: |
'''+'\\n'.join(lines)+f'''

SUMMARY

The browser counted {show(oldpx)} pixels in completed WebGPU image operations on the prior build, in trial order. The new build counted {show(newpx)}. These counts exclude full-screen presentation. In addition, the last available worker samples recorded {show(cachepx)} pixels copied from previously computed GPU results. Reused pixels are counted once per draw. They do not represent new GPU computations or distinct screen pixels. Most small calls still ran locally in Wasm.

The medians from direct swap posting through GPU completion were {show(gpu)} ms on the new build. This measures delivery after the guest submits the surface. It excludes the much longer wait for the guest to run the app and produce the frame.

'''
print(text)
Path('render/results.md').write_text(text.replace('\\n','\n'))
