import re, json,sys
def snapshots(label):
 data=open('perf/'+label+'.log').read()
 states=[]
 cur={}
 for l in data.splitlines():
  m=re.match(r'(\S+) ST(\d+) (\{.*\})',l)
  if m:
   if m[2]=='0':cur={'t':float(m[1])};states.append(cur)
   cur.update(json.loads(m[3]))
 return states
for label in sys.argv[1:]:
 s=snapshots(label)
 if not s:continue
 print(label)
 for d in s:
  print(d['t'], 'steps',d['jitSteps']//1000000, 'MB',d['wasmBytes']//1000000, 'runs',d['runs'],'calls',d['calls'],'lookups', d['lookups'],'one',d['runOne'],'cold',d['runCold'])
 print({k:v for k,v in s[-1].items() if v})
