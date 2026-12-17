from results import *
def analyze(k):
 pairs=[]
 for suffix in ['-first','-repeat']:
  buf=log(k+suffix)
  first_packet=re.findall(r'Input handoff (?:0|swipe) ([0-9.]+) ms',buf)
  for line in buf.splitlines():
   if not re.match('│ [012] ',line):continue
   cells=[s.strip() for s in line.split('│')]
   i=int(cells[1])
   pairs.append((float(first_packet[2*i]),None if cells[5]=='null' else float(cells[5]),float(cells[6]),float(first_packet[2*i+1]),float(cells[8])))
 assert len(pairs)==6
 print(k,pairs)
 print([median([x[j] for x in pairs if x[j]!=None]) for j in range(5)])
 return pairs
if __name__=='__main__':analyze('arc')
