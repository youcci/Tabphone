import collections,json,glob,sys,re
counts=collections.Counter()
for f in glob.glob('perf/'+sys.argv[1]+'-?.json'):
  data=json.load(open(f))
  for n in data['nodes']:
    name=n['callFrame']['functionName']
    name=re.sub('__rustc[0-9_]*','__rustc',name)
    if 'wasm-function' in name and int(re.search(r'\d+',name).group())<400:name='(dynamic)'
    counts[name]+=n['hitCount']
for k,v in counts.most_common(35):
 print("%4.1f"%(v*100/sum(counts.values())),k[:140])
