from classes import *
def digest(pc,n=64):
 d=read(pc,n);h=0xcbf29ce484222325
 for b, in struct.iter_unpack('<I',d):h=((h^b)*0x100000001b3)&((1<<64)-1)
 return hex(h)
def asm(pc,n):
 b=read(pc,n)
 insts=sp.check_output(['/opt/homebrew/opt/llvm/bin/llvm-mc','-triple=aarch64','-mattr=+v8.5a,+fullfp16,+dotprod,+bf16,+pauth','--disassemble'],input='\n'.join(' '.join(map(hex,b[i:i+4]))for i in range(0,n,4))+'\n',text=True,stderr=sp.DEVNULL).splitlines()
 insts=[v for v in insts if not v.strip().startswith('.text')]
 for i,ins in enumerate(insts):
  p=pc+i*4
  desc=ins.strip()
  if ins.strip().startswith(('bl\t','b\t')):
   try:
    loc=p+int(ins.strip().split('#')[1],0)
    desc+=' '+hex(loc)+' '+named.get(loc,'')
   except: pass
  print(hex(p),desc)
if __name__=='__main__':
 ctr=hits('rendprof')
 for arg in sys.argv[1:]:
  if arg=='hits':
   for k,v in ctr.most_common():
    if k in named:print(v,hex(k),named[k])
   continue
  if ':' in arg and arg[0]=='1':
   a,b=arg.split(':');asm(int(a,16),int(b,16));continue
  for a,name in named.items():
   if re.fullmatch(arg,name): 
    print(name,hex(a),'n',finish(a)-a,'samples',ctr[a],'fnv',digest(a))
    asm(a,min(64,finish(a)-a))
