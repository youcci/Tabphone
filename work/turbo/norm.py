import sys
argv=sys.argv[1:];sys.argv=sys.argv[:1]
from report import snapshots
for l in argv:
 s=snapshots(l)
 if not s: continue
 d=s[-1]; print(l,d['t'],d['jitSteps'],{k:round(d[k]*1e6/d['jitSteps'],2) for k in ('hostLds','hostSts','ldUnpriv','stUnpriv','resolves','jcCtx','flushedBase','lookCold','runOne','tlbScanned') if k in d})
