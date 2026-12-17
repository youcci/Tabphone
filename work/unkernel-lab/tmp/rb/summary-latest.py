from pathlib import Path
from collections import Counter
import json,re,hashlib
import sys,runpy
mod=runpy.run_path('tmp/rb/compare-states.py')
known=mod['known']()
checks=json.loads(Path('tmp/rb/check.log').read_text())
def run(label):
 s=Path('tmp/next-'+label+'.log').read_text(errors='replace')
 traces=[json.loads(line[8:]) for line in s.splitlines() if line.startswith('RBTRACE ')]
 matched=[];unknown=[]
 for e in traces:
  vs,fs=e["label"].split(" + ")
  assert re.fullmatch('[A-Za-z0-9_]+',fs)
  p=(e["fragment"] or e["vertex"] or [[0,0,None]])[0][2]
  on=any(x["selector"]==p and x["format"]==e["slots"][0][0] and e.get("links")==([[],[[x["symbol"],1,[],0,None,"custom_fn",95984]]] if x.get("symbol") else [[],[]]) for x in checks["variants"].get(fs,[]))
  (matched if on else unknown).append(fs)
 def counts(items):return dict(sorted(Counter(items).items()))
 first=re.search(r"\{ t: (\d+\.\d+), frames: '[1-9][0-9]*'",s)
 lock=re.search(r"Lock Screen verified, swiping up ([0-9.]+)",s)
 home=re.search(r"Home verified ([0-9.]+)",s)
 firstReject=re.search(r'Pipeline rejected: ([A-Za-z0-9_]+ \+ [A-Za-z0-9_]+)',s)
 return dict(lockScreenSeconds=float(lock[1]) if lock else None,homeSeconds=float(home[1]) if home else None,firstRejection=firstReject[1] if firstReject else None,
    fullTraceMatches=sum(mod["tracekey"](e) in known for e in traces),
    quartzCoreGlassPrograms=sorted(set(re.findall(r'^\[GPU\] QuartzCore glass executed: ([a-z0-9_]+)',s,re.M))),
    wallpaperExitsSignal9=len(set(re.findall(r'ikernel: pid (\d+) [^\n]*?CollectionsPoster[^\n]*?signal 9',s))),
    displayTimeout="Timed out waiting for the guest display service" in s,
    firstFramePollSec=float(first[1]) if first else None,startupRetries=s.count('[Startup] Retrying once'),invalidFunctionRanges=s.count('Pipeline rejected: descriptor (function range)'),iconServiceEligible='[RenderBox] GPU eligible for iconservicesagent' in s,
    uniqueRequests=len(traces),matchingLabVariants=counts(matched),otherRequests=counts(unknown),
    translatedFragmentNames=sorted(set(re.findall(r'Translated guest vertex and fragment pair (?:plane__vertex|plane_image_stretch_vertex|path_edges_vertex|path_interior_vertex|path_exterior_vertex|primitive_[a-z_]*vertex|alpha_effect_vertex|custom_effect_vertex) \+ ([a-z0-9_]+)',s))),
    rejectedPairs=sorted(set(re.findall(r'Pipeline rejected: ([A-Za-z0-9_]+ \+ [A-Za-z0-9_]+)',s))),samplerFailure='unable to allocate sampler' in s,
    harnessFailed='AssertionError' in s,homeVerified='Home verified' in s, rejectedBuffers=sorted(set(re.findall(r'Rejected Metal buffer \(([a-zA-Z0-9 _./-]+)\)',s))))
items=[run(x) for x in sys.argv[1:]]
print(json.dumps(items,indent=2))
