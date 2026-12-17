from pathlib import Path
import collections,json,glob,sys,re
name=sys.argv[1]
def analyze(start,end):
 d=collections.Counter()
 raw=collections.Counter()
 regions=collections.Counter()
 for f in glob.glob('stretch/'+name+'-?.json'):
  items=json.load(open(f))
  ns={n['id']:n for n in items['nodes']}
  parent={i:n for n in ns.values() for i in n.get('children',[])}
  t=0
  for i,dt in zip(items['samples'],items['timeDeltas']):
   t+=dt
   if not start<=t/1000<end:continue
   n=ns[i]
   a=n['callFrame']['functionName']
   if 'wait_timeout' in a or a=='(idle)':continue
   while not n['callFrame']['functionName'].startswith(('r0_','r1_')) and n['id'] in parent:
    n=parent[n['id']]
   b=n['callFrame']['functionName']
   if b.startswith(('r0_','r1_')):
    regions[b]+=dt
    x=int(b.split('_')[1],16)
    k='kernel' if b.startswith('r1') else 'ikernel' if x<0x580000 else 'render' if 0x184500000<=x<0x184700000 else 'objc' if 0x180400000<=x<0x180500000 else 'guest'
   elif 'compile' in a or 'ranslate' in a:k='jit'
   elif 'exec_plain' in a or 'exec_common' in a or 'decode' in a:k='interp'
   elif 'wasm-function' in a:k='otherwasm'
   else:k='rust'
   d[k]+=dt
   value=a
   if a.startswith('_R'):
    value='.'.join(re.findall('[0-9]+([a-zA-Z_]{2,})',re.sub(r'C[s0-9a-zA-Z_]+?_','',a))[-3:])
   elif a.startswith(('r0_','r1_')):value=k
   raw[value]+=dt
 def show(c,n):
  print(' '.join(f'{k}={round(v*100/sum(d.values()),1)}%' for k,v in c.most_common(n)))
 print(start,end);show(d,11);show(raw,15);show(regions,6)
for a in sys.argv[2:]:analyze(*map(int,a.split('-')))
