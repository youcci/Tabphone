from pathlib import Path
import collections,json,sys,re
exec(Path('accel/mods.py').read_text().split('libs=')[0])
s=Path('relay/named.log').read_text()
groups=collections.defaultdict(collections.Counter)
guests=collections.defaultdict(collections.Counter)
entries=collections.defaultdict(collections.Counter)
hits=collections.defaultdict(collections.Counter)
for trial,fragment in enumerate(s.split('PROFILE ')[1:],1):
 start={int(i):float(t)for i,t in re.findall(r'BEGIN (\d) ([.\d]+)',fragment)}
 news=[json.loads(line.split(' ',2)[2])for line in fragment.splitlines()if line.startswith('TRACE ')]
 if len(news)!=2:continue
 a,b=[float(re.search(r'^'+x+r' ([.\d]+)',fragment,re.M)[1]) for x in ('TAP','SWIPE')]
 phases=[]
 for action,t,q in zip(('Clock','Home'),[a,b],news):
  motion=next(j[0]for j in q['events']if j[1]=='motion' and j[3])
  end=next(j[0]for j in reversed(q['events'])if j[1]=='SwapEnd')
  phases.extend([(t,t+motion,action+' before'),(t+motion,t+end,action+' after')])
 for idx,begin in start.items():
  js=json.loads(Path(f'relay/profile{trial}-{idx}.json').read_text())
  ns={n['id']:n for n in js['nodes']}
  parent={i:n for n in ns.values() for i in n.get('children',[])}
  t=begin
  for i,dt in zip(js['samples'],js['timeDeltas']):
   t+=dt/1000
   key=next((k for a,b,k in phases if a<=t<b),None)
   if not key:continue
   n=ns[i]
   name=n['callFrame']['functionName']
   while n:
    m=re.match('r[01]_([0-9a-f]+)',n['callFrame']['functionName'])
    if m:
     pc=int(m[1],16)
     guests[key][lib(pc)]+=1
     entries[key][pc]+=1
     break
    n=parent.get(n['id'])
   if re.match('r[01]_',name):group='compiled ARM64'
   elif 'wait_timeout' in name or name=='(idle)' or 'thread_parker' in name:group='sleep'
   elif '3jit' in name or 'vetro_jit' in name:group='JIT'
   elif 'vetro_machine' in name:group='machine'
   elif 'vetro_cpu' in name:group='interpreter'
   elif 'vetro_mmu' in name:group='mmu'
   elif 'wasm-function' in name:group='other wasm'
   elif name.startswith('_R'):group='other rust'
   else:group='other'
   groups[key][group]+=1
   if group not in ('compiled ARM64','sleep'):hits[key][name]+=1
for key,dist in groups.items():
 total=sum(dist.values())
 def fmt(x):return ', '.join('%s %.1f%%'%(k,100*v/total)for k,v in x.most_common(9))
 print(key,total,fmt(dist));print(fmt(guests[key]))
 print(' '.join(f'{hex(p)}:{lib(p)}:{v}'for p,v in entries[key].most_common(8)))
 for n,v in hits[key].most_common(6):print(round(100*v/total,1),n[:110])
