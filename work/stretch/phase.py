import collections,json,glob,sys,re
d=collections.defaultdict(collections.Counter)
for f in glob.glob('stretch/'+sys.argv[1]+'-?.json'):
 items=json.load(open(f))
 ns={n['id']:n for n in items['nodes']}
 parent={i:n for n in ns.values() for i in n.get('children',[])}
 t=0
 for i,dt in zip(items['samples'],items['timeDeltas']):
  t+=dt
  n=ns[i]
  a=n['callFrame']['functionName']
  while not n['callFrame']['functionName'].startswith(('r0_','r1_')) and n['id'] in parent:
   n=parent[n['id']]
  b=n['callFrame']['functionName']
  k='rust'
  if b.startswith(('r0_','r1_')):
   x=int(b.split('_')[1],16)
   k='kernel' if b.startswith('r1') else 'ikernel' if x<0x580000 else 'render' if 0x184500000<=x<0x184700000 else 'objc' if 0x180400000<=x<0x180500000 else 'guest'
  elif 'wait_timeout' in a or a=='(idle)':k='idle'
  elif 'compile' in a or 'ranslate' in a:k='jit'
  elif 'exec_plain' in a or 'exec_common' in a or 'decode' in a:k='interp'
  elif 'wasm-function' in a:k='otherwasm'
  d[t//1000000][k]+=dt
ks='idle kernel ikernel render objc guest jit interp otherwasm rust'.split()
print('    '+' '.join(k[:5].rjust(5) for k in ks))
for i,c in sorted(d.items()):
 print('%3d'%i,*['%5d'%(100*v/sum(c.values()))for v in [c[k] for k in ks]])
