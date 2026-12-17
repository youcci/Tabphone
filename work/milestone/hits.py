import json,re,collections,glob,sys
c=collections.Counter()
for f in glob.glob('perf/'+sys.argv[1]+'-?.json'):
 for n in json.load(open(f))['nodes']:
  a=n['callFrame']['functionName']
  if a.startswith(('r0_','r1_')):a='GUEST'
  c[a]+=n['hitCount']
print(sum(c.values()))
for k,v in c.most_common(28):print(v,k[:92])
