import sys
for name in sys.argv[1:]:
 data=open('perf/'+name+'-serial.log').readlines()
 stats=list(map(int,[line for line in data if line.startswith('[blends]')][-1].split()[1].split(',')))
 for i in [0,40]:
  print('over' if not i else 'expand',sum(stats[i:i+20]),sum(stats[i+20:i+40]),[(1<<k,stats[i+k],stats[i+k+20]) for k in range(20) if stats[i+k]])
