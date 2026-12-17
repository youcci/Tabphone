import json,sys
for f in sys.argv[1:]:
 d={}
 for l in open("stretch/"+f+".log"):
  if l.startswith("JIT "):d.update(json.loads(l.split(" ",2)[-1]))
  if l.startswith(("home frame","clock frame")):
   print(f,l.strip())
   print(" ".join(k+":"+str(round(d.get(k,0)/1000)) for k in "jitSteps jcProbes jcEvicts jcCtx memoHits resolveHits resolves calls runs lookCold tlbiPartial tlbScanned tlbFills hostLds hostSts".split()))
