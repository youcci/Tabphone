from pathlib import Path
from collections import Counter
import json,re,hashlib
import sys
checks=json.loads(Path('tmp/rb/check.log').read_text())
def run(label):
 s=Path('tmp/next-'+label+'.log').read_text(errors='replace')
 traces=[json.loads(line[8:]) for line in s.splitlines() if line.startswith('RBTRACE ')]
 matched=[];unknown=[]
 for e in traces:
  vs,fs=e["label"].split(" + ")
  assert re.fullmatch('[A-Za-z0-9_]+',fs)
  p=(e["fragment"] or e["vertex"] or [[0,0,None]])[0][2]
  on=any(x["selector"]==p and x["format"]==e["slots"][0][0] and e.get("links")==[[],[]] for x in checks["variants"].get(fs,[]))
  (matched if on else unknown).append(fs)
 def counts(items):return dict(sorted(Counter(items).items()))
 first=re.search(r"\{ t: (\d+\.\d+), frames: '[1-9][0-9]*'",s)
 return dict(firstFramePollSec=float(first[1]) if first else None,iconServiceEligible='[RenderBox] GPU eligible for iconservicesagent' in s,
    uniqueRequests=len(traces),matchingLabVariants=counts(matched),otherRequests=counts(unknown),
    translatedFragmentNames=sorted(set(re.findall(r'Translated guest vertex and fragment pair (?:plane__vertex|plane_image_stretch_vertex|path_exterior_vertex) \+ ([a-z0-9_]+)',s))),
    rejectedPairs=sorted(set(re.findall(r'Pipeline rejected: ([A-Za-z0-9_]+ \+ [A-Za-z0-9_]+)',s))),samplerFailure='unable to allocate sampler' in s,
    harnessFailed='AssertionError' in s,homeVerified='Home verified' in s)
items=[run(x) for x in sys.argv[1:]]
print(json.dumps(items,indent=2))
