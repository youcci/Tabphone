import sys,json
for name in sys.argv[1:]:
 for line in open(name):
  if not line.startswith('TIMELINE collapse'):continue
  t=json.loads(line.split(' ',2)[2])
  moves=[]
  for ts,k,a,*v in t['timeline']:
   if k=='SwapEnd':continue
   if k=='upload' and not v:continue
   if not v:continue
   moves.append(f'{ts} {a or "p"} '+','.join(map(str,v[3:5]))+(' ref'+','.join(map(str,v[-2:])) if k=='upload' else ''))
  print('; '.join(moves)[:1050])
