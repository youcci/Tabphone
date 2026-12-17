from pathlib import Path
import math
exec(Path('hinge/docs.py').read_text().split('name=sys.argv')[0])
def log(name):return Path('lookup/'+name+'.log').read_text()
def results(name):
 rows=parse(name+'-first')+parse(name+'-repeat')
 # use the unrounded times from the final table
 t=[]
 for suffix in ['-first','-repeat']:
  matches=re.findall(r'│ [012] +│ ([0-9.]+) +│ ([0-9.]+) +│',log(name+suffix))
  assert len(matches)==3
  t+=matches
 rows=[tuple((float(t[i][j]),)+r[j][1:]for j in range(2))for i,r in enumerate(rows)]
 for r in rows:
  assert all(q[0]>0 and q[3]>0 for q in r)
 return rows
def stats(rows):
 return (sum(f[1]>=60 and f[2]<=25 for row in rows for f in row),max(f[2] for row in rows for f in row))
def first(rows):return med(rows[::3])
def later(rows):return med(rows[1:3]+rows[4:])
def describe(name):
 rows=results(name)
 print(name,'all',cells(med(rows)),stats(rows))
 print('restored',cells(first(rows)),'later',cells(later(rows)))
 print('work',[[int(row[i][6]) for row in rows] for i in [0,1]])
 print('mips',[round(median(row[i][6]/row[i][0]for row in rows),1) for i in [0,1]])
 print('deadline misses',sum(f[3]>=250 for row in rows for f in row),sum(row[0][0]>=2 or row[1][0]>=1 for row in rows))
if __name__=='__main__':
 for name in ['stacklink','smooth']:describe(name)
