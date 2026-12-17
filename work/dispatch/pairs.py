from results import *
import re
def runs(tag):
 rows=[]
 for suffix in ['pairone','pairtwo']:
  name=tag+'-'+suffix
  s=log(name)
  assert 'SwapEnd frames' in s and s.count('worker and GPU timing')==6
  assert 'TimeoutError' not in s and 'live final swap false' not in s
  matches=re.findall(r'│ [012] +│ ([0-9.]+) +│ ([0-9.]+) +│',s)
  assert len(matches)==3
  for i,r in enumerate(parse(name)):
   rows.append(tuple((float(matches[i][j]),)+r[j][1:]for j in range(2)))
  if tag=='prism':
   assert re.search(r'\[luma\] (\d+) WebGPU table pixels, 0 Wasm',s)
 return rows
def bench(rows):
 return (cells(med(rows)),stats(rows),med(rows)[0][6],med(rows)[1][6])
def table(rows):
 v=med(rows)
 return ' | '.join([f'{q[0]:.3f} s' for q in v]+[f'{q[3]:.0f} ms' for q in v]+[f'{q[6]:,.0f} M' for q in v]+[f'{stats(rows)[0]} of {2*len(rows)}'])
def write_pairs():
 controls=runs('lines');candidate=runs('prism')
 old=results('lines')+controls
 new=results('prism')+candidate
 for name,rows in [('control',controls),('candidate',candidate),('old total',old),('new total',new)]:print(name,bench(rows))
 s=Path('dispatch/report.md').read_text()
 fallback=Path('dispatch/fallback.log').read_text()
 assert 'Final luma [luma] 0 WebGPU table pixels, 1870589 Wasm table pixels' in fallback
 assert 'Final merge [merge] 830522 WebGPU table pixels, 0 Wasm table pixels' in fallback
 s=s.replace('A private differential test compared', 'In a separate browser session the test deliberately failed only the luma shader compilation. The last sample recorded 1,870,589 luma pixels using the Wasm table and 830,522 merge pixels still using WebGPU. A private differential test compared')
 pos=s.index('### Luma blends and repeated vector fills')
 out=f"""### Follow-up comparison with the previous build

Another four Chromium sessions ran in the order previous, current, current, previous. Each used the same saved Home Screen and three round trips with no build, profiler or other test running concurrently. The last two columns before the frame checks estimate ARM64 instructions across all cores in millions. These estimates come from periodic worker samples. They vary with guest scheduling, background work and the time of the last sample.

| Build and sample | Clock | Home | Opening response | Closing response | Clock instructions | Home instructions | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Previous, six follow-up trips | {table(controls)} |
| Current, six follow-up trips | {table(candidate)} |
| Previous, all twelve trips | {table(old)} |
| Current, all twelve trips | {table(new)} |

The combined rows include the initial comparison above. They exclude the pointer test, the earlier 15 FPS check, the busier checkpoint and diagnostic builds. No action met the 250 ms response requirement in the current build. The short-row tests measure the work saved inside two specific loops. App launches and gestures also depend on how much code the guest runs before it submits the next frame.

"""
 assert all(q[3]>=250 for row in new for q in row)
 s=s[:pos]+out+s[pos:]
 v=med(new)
 a=s.index('**Performance.**');b=s.index('## Start')
 s=s[:a]+f'''**Performance.** Over twelve round trips from the same saved Home Screen, Clock reopened in a median {v[0][0]:.3f} seconds and swiping Home took {v[1][0]:.3f} seconds. The first matching visible motion took {v[0][3]/1000:.2f} seconds on opening and {v[1][3]/1000:.2f} seconds on closing. The [real-time checks](#current-interaction-tests) still fail. The [follow-up comparison](#follow-up-comparison-with-the-previous-build) combines the first two sessions with two additional sessions for each build.

'''+s[b:]
 s=s.replace('The two fresh sessions each reopened','In the first comparison, two fresh sessions each reopened')
 s=s.replace('The release keeps the smaller cache and the earlier compilation policy of 96 visits for unseeded code.', 'The release keeps the smaller cache and the previous 96-visit threshold for unseeded code.')
 s=s.replace('1. Measure the time spent waiting for event delivery and the time SpringBoard spends handling the event separately. Keep the probes out of frequently called layer setters. For an earlier presentation, require geometry from the guest that identifies the accepted transition.', '1. Separate time in the guest input queue from time inside SpringBoard. Measure the branches that cross between interpreted and compiled code before the guest confirms a transition. A button highlight alone cannot identify the destination window.')
 s=s.replace('2. Profile the guest drawing work between first motion and the next matching surface. Look for adjacent sampling and color operations that can share a WebGPU submission without exposing incomplete results to the CPU.', '2. Look for more rows that can reuse precomputed WebGPU results. Check how often each operation occurs before the first window update and how often it occurs during subsequent drawing.')
 s=s.replace('`app/merge.mjs` and `app/display.mjs`','`app/merge.mjs`, `app/luma.mjs` and `app/display.mjs`')
 s=s.replace('The final worker samples in the two timed sessions reported','The final worker samples in the first two timed sessions reported')
 s=s.replace('The pixel tests cover packed modulation, masked blending,','The pixel tests cover all luma weight pairs, packed modulation, masked blending,')
 Path('dispatch/final.md').write_text(s)
if __name__=='__main__':write_pairs()
