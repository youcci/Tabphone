from pathlib import Path
src=Path('baseline.py').read_text().replace('baseline.qcow2','ref-time.qcow2')
front=src[:src.index('for i in range(120):\n tag')]
last=src[src.index('"""\nscript='):]
body="""import threading
def touch():
 time.sleep(34)
 for step in range(14):
  s.sendall(struct.pack('<IIIff',0x43544449,0,0 if step==0 else 2 if step==13 else 1,.5,.997-min(step,12)*.055))
  time.sleep(.017)
 print('SWIPED',time.monotonic()-t)
threading.Thread(target=touch,daemon=True).start()
def contrast(b,x,y):
 high=0
 for j in range(y-28,y+28,3):
  for i in range(x-28,x+28,3):
   a=(j*640+i)*4
   if max(abs(b[a+k]-b[a+12+k]) for k in range(3))>43:high+=1
 return high
last=0
while True:
 tag,w,h,seq=struct.unpack('<4I',recv(16))
 if tag==0x57504449 and w==0 and time.monotonic()-t<37:
  for down in (1,0):
   s.sendall(struct.pack('<5I',0x594b4449,12,48,down,0));time.sleep(.07)
 if tag!=0x42464449:continue
 b=recv(w*h*4)
 tick=int(time.monotonic()-t)
 if tick==last:continue
 last=tick
 if w!=640 or h!=1384:continue
 score=[contrast(b,x,y) for y in (433,569,704,836) for x in (110,245,380,510)]
 print('ICONCOUNTS',tick,score,flush=True)
"""
exec(compile(front+body+last,'reference','exec'))
