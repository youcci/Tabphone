from pathlib import Path
import statistics, sys
exec(Path('span/account.py').read_text().split('for tag in sys.argv')[0])
def profile(row):
 starts=sum(row[j] for j in (0,8,16))
 samples=sum(row[j+1]for j in (0,8,16))
 base=row[25]/samples
 est=[starts,samples,base]
 runs=[]; gaps=[]
 for j in (0,8,16):
  count,n,ns,over,g,delay,slow,steps=row[j:j+8]
  run=ns/n-base
  gap=delay/g-base
  runs.append(count*run/1e6)
  gaps.append(count*gap/1e6)
  est.extend([run,gap,steps/g,100*g/n,over,slow])
 total=sum(runs+gaps)
 cold=gaps[0]+gaps[1]+runs[1]
 est.extend(runs+gaps+[total,cold,100*cold/total])
 return est
def info(tag):
 for name,rows in zip(('Clock','Home'),observations(tag)):
  summary=[profile(x) for x in rows]
  print(name)
  for row in summary+[stats(summary)]:
   print('n %d sample %d base_ns %.1f'%tuple(row[:3]),'jit %.0f gap %.0f steps %.1f match %.2f large %d %d'%tuple(row[3:9]),'zero %.0f gap %.0f steps %.1f match %.2f large %d %d'%tuple(row[9:15]))
   print('ms runs+gaps',*[round(x,2)for x in row[21:27]],'total %.1f cold %.1f fraction %.1f'%tuple(row[-3:]))
if __name__=='__main__': info('elapsed')
