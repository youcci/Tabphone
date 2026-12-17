from kernel import *
def show(pc,n):
 b=read(pc,n)
 insts=sp.check_output(['/opt/homebrew/opt/llvm/bin/llvm-mc','-triple=aarch64','-mattr=+v8.5a,+fullfp16,+dotprod,+bf16,+pauth','--disassemble'],input='\n'.join(' '.join(map(hex,b[i:i+4]))for i in range(0,n,4))+'\n',text=True,stderr=sp.DEVNULL).splitlines()
 for i,ins in enumerate(insts):print('%x'%(pc+i*4),ins.strip().split('//')[0].strip())
for val in sys.argv[1:]:
 a,b=val.split(':')
 show(int(a,16),int(b,16))
