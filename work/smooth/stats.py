from pathlib import Path
import sys
exec(Path('smooth/results.py').read_text().split("if __name__")[0])
def log(name):return Path('smooth/'+name+'.log').read_text()
for name in sys.argv[1:]:
 t=log(name)
 for word in ('expand','collapse'):
  print(name,word)
  moves=[float(x)for x in re.findall(word+r' first visible layer change in ms ([0-9.]+)',t)]
  print('first motion',moves)
  for line in t.splitlines():
   if line.startswith('TRACE '+word):
    import json
    d=json.loads(line.split(' ',2)[2])
    a=[q for q in d['moments'] if q[-1]==word]
    if not a:continue
    print('start',d['events'][0][:3],a[0][0],'last',a[-1][0],'end',d['events'][-1][0])
