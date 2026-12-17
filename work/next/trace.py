import collections,json,glob,sys,re
for f in sorted(glob.glob('perf/'+sys.argv[1]+'-?.json')):
  data=json.load(open(f))
  nodes={n['id']:n for n in data['nodes']}
  parents={i:n['id'] for n in data['nodes'] for i in n.get('children',[])}
  def stack(n):
    if n not in parents:return ''
    return stack(parents[n])+' '+nodes[n]['callFrame']['functionName'].split('E')[-1][-32:]
  trace=collections.Counter()
  for n in nodes.values():
    name=n['callFrame']['functionName']
    if sys.argv[2] in name:trace[stack(n['id'])]+=n['hitCount']
  print(f,trace.most_common(3))
