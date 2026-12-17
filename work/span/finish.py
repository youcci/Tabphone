exec(open('span/docs.py').read())
from statistics import median
import math
rows=results('relay')
v=med(rows)
chrono=log('relay-first')+log('relay-repeat')
frames,gap=stats(rows)
assert all('TimeoutError' not in log('relay-'+name)for name in ['first','repeat','standalone'])
def details(t):
 m=re.findall(r'(?:expand|collapse) worker and GPU timing \{\s+inputToGeometryMs: ([0-9.]+),\s+geometryToMotionMs: ([0-9.]+),\s+inputToSwapMs: ([0-9.]+),\s+swapToVisibleMs: ([0-9.]+)',t)
 return [tuple(map(float,q))for q in m]
def phase_table(log):
 c=details(log)
 assert len(c)==12
 out="""| Interval | Opening Clock | Returning Home |
| --- | ---: | ---: |
"""
 for label,key in [('Input to matching guest geometry',lambda x:x[0]),('Geometry to first visible layer motion',lambda x:x[1]),('Geometry to matching surface from guest',lambda x:x[2]-x[0]),('Surface handoff through GPU completion',lambda x:x[3])]:
  out+='| '+label+' | '+' | '.join(f'{median(key(x) for x in c[j::2]):,.1f} ms'for j in range(2))+' |\n'
 return out
print(cells(v),frames,gap)
print(phase_table(chrono))
paragraph('**Performance.**',f"""**Performance.** In six round trips on the original settled checkpoint, Clock reopened in a median {v[0][0]:.3f} seconds and returning Home took {v[1][0]:.3f} seconds. The first matching motion appeared after {v[0][3]/1000:.2f} seconds on opening and {v[1][3]/1000:.2f} seconds on closing. The [real-time checks](#current-interaction-tests) still fail. A [separate comparison](#checkpoint-training-on-four-cores) tested hints from all four workers while keeping the saved system and browser build fixed.""")
table='''| Session and cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for i,row in enumerate(rows):
 table+=f'| {i//3+1}.{i%3+1} | {cells(row)} |\n'
table+=f'| Median | {cells(v)} |\n'
prev=s.index('Desktop Chromium ran the compact 640',s.index('### Current interaction tests'))
end=s.index('### Repeated comparison on the settled checkpoint',prev)
prevdata=s[prev:end]
pointer=parse('relay-standalone')
motion=med(pointer)
stroke=median(float(x) for x in re.findall('Bottom-edge pointer stroke in ms ([0-9.]+)',log('relay-standalone')))
gate=Path('stretch/relay-gate.log').read_text()
gt,gh=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',gate).groups())
coverage=Path('stretch/relay-coverage.log').read_text()
def num(k):return int(re.search(k+": '(\\d+)'",coverage).group(1))
saved=Path('span/relay-resave.log').read_text()
assert 'New checkpoint completed Clock and Home'in saved
n=int(re.search(r'hints: (\d+)',saved).group(1))
actual=f"""Desktop Chromium ran the compact 640 × 1384 display with four Wasm workers and hardware WebGPU. Two fresh browser sessions each reopened a suspended Clock app three times. Timing starts at input. A visible response needs matching window motion. Each endpoint needs a new, matching guest image. The FPS and gap columns cover distinct WebGPU canvas samples between the first and last layer draws. They exclude the waits at either end and do not measure display scanout.

{table}
{frames} of the twelve animations met both frame requirements before rounding. The largest gap between distinct samples was {gap:.2f} ms. Timing was dominated by work before the guest posted the destination surface. The two rows that begin at geometry overlap. Each interval was calculated within an action before taking the median.

{phase_table(chrono)}
The previous ten-second and 15 FPS requirement passed in a separate three-cycle test with median times of {gt:.3f} seconds for Clock and {gh:.3f} seconds for Home. The captures come from its last cycle, four seconds after a matching Clock image and three seconds after a matching Home image. Clock still shows clipped controls at the bottom. Recognizing an image cannot establish that all controls are drawn or the app is ready for further input.

On the busier Interactive checkpoint a separate run exercised eight direct WebGPU pixel operations on {num('processedPixels'):,} pixels, including {num('matrices'):,} RenderBox matrices, {num('tints'):,} QuartzCore tints and {num('halfSpans'):,} half-float spans. Two additional WebGPU passes generated the luma and merge tables. These tests are separate from the timed round trips.

The save and restore check on the settled system completed a Clock round trip, saved a new checkpoint containing {n:,} unique JIT hints and stopped that VM. It selected the downloaded file with the same three system files, restored Home and completed another round trip with WebGPU. The checkpoint stayed private and the original files were unchanged.

### Direct gestures

A separate three-cycle session started a pointer stroke at 99.7% of the display height, then moved up in twelve steps before release. Timing began at pointer down. All three gestures returned to a live Home surface. The median stroke took {stroke:.0f} ms, the first matching return motion appeared after {motion[1][3]:.0f} ms and Home arrived after {motion[1][0]:.3f} seconds. Horizontal paging remains unverified.

"""
end2=s.index('### Checkpoint training',end)
end3=s.index('### From touch delivery',end2)
s=s[:prev]+actual+s[end2:end3]+'### Previous graphics release\n\n'+prevdata.replace('### Direct gestures','### Earlier direct gesture test').replace('The captures come from','The earlier captures came from')+s[end:end2]+s[end3:]
paragraph('The current release passed',"""The current release passed 431 Rust library and system tests, two native checkpoint hint tests, 55 native JIT tests and 35 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored.""")
Path('span/report.md').write_text(s)
