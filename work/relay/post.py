from pathlib import Path
import re,statistics,sys
def details(name):
 text=Path('relay/'+name+'-post.log').read_text()
 nums=lambda k:list(map(float,re.findall(r'  '+k+r': ([.\d]+)',text)))
 rows=[]
 times=re.findall(r'│ [012] +│ ([0-9.]+) +│ ([0-9.]+) +│',text)
 assert len(times)==3 and text.count('live final swap true')==6
 assert text.count('worker and GPU timing')==6
 for i in [0,1]:
  phase=[nums(key)[i::2] for key in ['inputToGeometryMs','geometryToMotionMs','inputToSwapMs','swapToVisibleMs']]
  responses=list(map(float,re.findall('first visible layer change in ms ([0-9.]+)',text)))[i::2]
  assert all(len(q)==3 for q in phase)
  assert len(responses)==3
  for j in range(3):
   a,b,c,d=(q[j]for q in phase)
   assert min(a,b,c,d)>=0 and a<=c and a+b<=c+d
   assert abs(a+b-responses[j])<.001 and abs(c+d-float(times[j][i])*1000)<.001
  rows.append([statistics.median(map(float,(q[i]for q in times))),statistics.median(responses)]+[statistics.median(q)for q in phase])
 return rows
if __name__=='__main__':
 for name in sys.argv[1:]:
  print(name)
  for row in details(name):print(*[round(k,3)for k in row])
