from pathlib import Path
import sys
sys.path.insert(0,'chron')
from event import timeline,median
trials=timeline('pathentry/route.log')
event='UIApplication::sendEvent:'
print('First delivery, first gesture callback, uniform scale, matching motion, after delivery wall ms, steps millions after delivery')
for action,gesture,motion in [('clock','UITapGestureRecognizer::touchesEnded:withEvent:','motionopen'), ('home','UIPanGestureRecognizer::touchesMoved:withEvent:','motionclose')]:
 rows=[]
 for kind,d in trials:
  if kind!=action:continue
  rows.append([d[k][0] for k in (event,gesture,'CA4',motion)]+[d[motion][i]-d[event][i] for i in [0,2]])
 assert len(rows)==3
 print(action,[round(median(c),2)for c in zip(*rows)])
