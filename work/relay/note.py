from pathlib import Path
from post import details
import statistics,re
a,b=details('stacklink')
u,v=details('selective')
t=Path('relay/study.md')
body=t.read_text()
assert '### Separating' not in body
extra="""
### Separating guest and display delays

The stricter timing harness records when the coordinator posts matching window geometry, when the first visibly changed sample finishes, when the coordinator sends the matching surface and when the GPU finishes that image. A separate three-cycle launcher test gave the following medians in milliseconds. Each column has its own median. Delivery includes main thread scheduling and the test's GPU readback overhead.

| Action | Input to geometry | Geometry to motion | Input to matching swap | Swap to visible |
| --- | ---: | ---: | ---: | ---: |
"""
for name,row in [('Clock',a),('Home',b)]:extra+='| '+name+' | '+' | '.join(f'{k:.2f}' for k in row[2:])+' |\n'
extra+=f"""
A repeat comparison used the updated harness for both compilation thresholds. At 96 entries the median times were {a[0]:.3f} s and {b[0]:.3f} s for Clock and Home. At 192 entries they were {u[0]:.3f} s and {v[0]:.3f} s. The median visible responses were {a[1]:.0f} and {b[1]:.0f} ms at 96, compared with {u[1]:.0f} and {v[1]:.0f} ms at 192. Each setting ran in a fresh browser session.

In two other diagnostic round trips, Chromium sampled all four Wasm workers. Before the first opening and closing motion messages, about 51% and 48% of worker samples respectively were in waits or idle. This includes cores waiting for guest work. The proportions describe worker activity and cannot be interpreted as recoverable wall time. After those messages, about 7% and 12% of the samples respectively had a translated QuartzCore region on the stack. The private profiles include guest addresses and are excluded from the package.

The largest delay is before the first matching guest message. The next CPU measurement should distinguish a core waiting for an interrupt from a runnable core waiting for the coordinator to advance the shared clock. After motion starts, the QuartzCore routines that compute mask coverage and convert normal vectors to half precision are candidates for larger GPU batches.
"""
t.write_text(body+extra)
