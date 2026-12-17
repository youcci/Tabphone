from results import *
import json
s=log('span-pointer')
rows=parse('span-pointer')
strokes=list(map(float,re.findall(r'Bottom-edge pointer stroke in ms ([0-9.]+)',s)))
assert len(strokes)==3
p=med(rows)[1]
out=f"""### Direct gestures

In an additional three-cycle test the mouse started on the display at 99.7% of the height and moved upward in twelve steps before release. The median stroke took {median(strokes):.0f} ms. Timing began with pointer down. The first matching return motion took a median {p[3]:.0f} ms and a newly posted Home image took {p[0]:.3f} seconds. Native tests ran concurrently with this separate check, so these numbers should not be used to rank the two input methods.

The six button-based round trips above also checked for an early darkening confined to the tapped Clock icon. The image test detected that change on three taps, at 216, 528 and 234 ms. These events are excluded from the window motion result.

"""
if Path('ahead/test-span.log').exists():
 s=Path('ahead/test-span.log').read_text()
 if 'First matching grid motion' in s:
  moved=json.loads(re.search('Direct guest grid motion (.*)',s).group(1))
  first=next((x for x in moved if abs(x['shift'])>=8 and x['base']>=6 and x['score']<x['base']*.65),None)
  out+='A separate horizontal drag held for six seconds before reversing. The test compared 24 rows of luminance samples across the icon grid, using direct guest images posted after pointer down. '
  if first:
   out+=f"The first shift of at least eight pixels with a clear reduction in matching error was {first['shift']} pixels at {first['ms']} ms."
  else:
   out+=f"No clear shift of at least eight pixels was detected across {len(moved)} direct images. Horizontal paging remains unverified."
  out+='\n\n'
Path('ahead/drag.md').write_text(out)
print(out)
if Path('lookup/span-standalone.log').exists() and 'SwapEnd frames' in log('span-standalone'):
 rows=parse('span-standalone')
 st=list(map(float,re.findall(r'Bottom-edge pointer stroke in ms ([0-9.]+)',log('span-standalone'))))
 assert len(st)==3
 p=med(rows)[1]
 out=out.replace('The six button-based', f'A second three-cycle session ran on its own. Median stroke duration was {median(st):.0f} ms. The first matching return motion took {p[3]:.0f} ms and the matching Home image took {p[0]:.3f} seconds at the median. All three gestures returned to a live Home surface.\n\nThe six button-based')
out=out.replace('Horizontal paging remains unverified.', 'A capture nine seconds after release showed part of the neighboring page along the left edge while the Home icons remained in place. Horizontal paging still needs work.')
Path('ahead/drag.md').write_text(out)
