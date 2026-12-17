exec(open('accel/mods.py').read().split('libs=')[0])
for phase in ('open','close'):
 c=collections.Counter();methods=collections.Counter(); procs=collections.Counter()
 for f in glob.glob('perf/jit-cost-'+phase+'-?.json'):
  nodes=json.load(open(f))['nodes']
  parent={i:n for n in nodes for i in n.get('children',[])}
  for n in nodes:
   v=n['hitCount'];name=n['callFrame']['functionName'];i=n
   if re.match('r[01]_',name):group='translated'
   elif 'wait_timeout' in name:group='sleep'
   elif '3jit' in name or 'vetro_jit' in name:group='JIT'
   elif 'vetro_machine' in name:group='machine'
   elif 'vetro_cpu' in name:group='interpreter'
   elif 'vetro_mmu' in name:group='mmu'
   elif 'wasm-function' in name:group='wasm-stub'
   elif name.startswith('_R'):group='other-rust'
   else:group='other'
   c[group]+=v
   if group not in ('translated','sleep'):methods[name]+=v
   while i:
    k=i['callFrame']['functionName']; m=re.match('r[01]_([0-9a-f]+)',k)
    if m:procs[lib(int(m[1],16))]+=v;break
    i=parent.get(i['id'])
 total=sum(c.values())
 if not total:continue
 def fmt(d):return ', '.join(f'{k} {v*100/total:.1f}%' for k,v in d.most_common(9))
 print(phase,total,fmt(c));print(fmt(procs))
 for k,v in methods.most_common(9):print(f'{v*100/total:.1f}%',k[:100])
