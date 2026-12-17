from pathlib import Path
src=Path('relay/group.py').read_text().replace('relay/named.log','relay/wait.log').replace('relay/profile{trial}', 'relay/wait{trial}').replace("exec(Path('accel/mods.py').read_text().split('libs=')[0])","def lib(pc):return 'guest'")
a=src.index('   n=ns[i]')
b=src.index('for key,dist in groups.items()')
src=src[:a]+'''   n=ns[i]
   mark='running'
   while n:
    name=n['callFrame']['functionName']
    if 'measure_interrupt' in name:mark='interrupt';break
    if 'measure_horizon' in name:mark='horizon';break
    if 'measure_poweroff' in name:mark='poweroff';break
    if 'wait_timeout' in name:mark='unknown'
    if '(idle)' in name:mark='idle'
    n=parent.get(n['id'])
   groups[key][mark]+=1
   guests[key][mark]+=dt
   entries[(key,idx)][mark]+=1
''' +src[b:src.index(" print(key,total",b)]+'''
 print(key,total,fmt(dist),'weighted',','.join(f'{k}={v*100/sum(guests[key].values()):.1f}' for k,v in guests[key].most_common()))
result='| Phase | Samples | Waiting for a guest interrupt | Waiting at the execution limit |\\n| --- | ---: | ---: | ---: |\\n'
for k in ['Clock before','Home before','Clock after','Home after']:
 if not groups.get(k):continue
 s=groups[k]
 n=sum(s.values())
 result+=f"| {k.replace(' before',', before motion').replace(' after',', after motion')} | {n:,} | {100*s['interrupt']/n:.1f}% | {100*s['horizon']/n:.1f}% |\\n"
Path('relay/waits.md').write_text(result)
'''
exec(src)
