from events import *
data=list(read(sys.argv[1]))
for name,tt,t,o,p,q,swap,v in data:
 k=name.split('::')[-1].strip(':')
 if t<7000:continue
 if k in ['setDuration','setBeginTime','setDamping','setStiffness','setVelocity','setMass']:x=f(v[6])
 elif k=='setAffineTransform': x=list(map(f,v[12:18]))
 elif k in ['setTransform','setSublayerTransform']:x=[f(v[i+12]) for i in [0,1,4,5,12,13]]
 elif k in ['addAnimation:forKey','_copyRenderAnimationForLayer','setContents','setLayer','setValue:velocity']:x=hex(p)
 elif k=='setFrame' or k=='setBounds':
  if f(v[8])<180 or f(v[9])<220:continue
  x=list(map(f,v[6:10]))
 else:continue
 print(t,hex(tt),swap,k,hex(o),x)
