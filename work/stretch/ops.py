import collections,subprocess as sp,json,sys
c=collections.Counter()
for l in open('stretch/ops.log'):
 if l.startswith('TRACE ') and '[' in l:
  a=list(map(int,json.loads(l.split(' ',2)[2])))
  for k,v in zip(a[::2],a[1::2]):c[k]+=v
if c:
 top=c.most_common(1000)
 b=b''.join((k&0xffffffff).to_bytes(4,'little') for k,v in top)
 insts=sp.check_output(['/opt/homebrew/opt/llvm/bin/llvm-mc','-triple=aarch64','-mattr=+v8.5a,+fullfp16,+dotprod,+bf16,+pauth','--disassemble'],input='\n'.join(' '.join(map(hex,b[i:i+4]))for i in range(0,len(b),4))+'\n',text=True,stderr=sp.DEVNULL).splitlines()
 f=collections.Counter(); bins=collections.Counter()
 for i,((k,v),inst) in enumerate(zip(top,insts)):
  f[hex(k>>32)]+=v
  bins[inst.strip().split()[0]]+=v
  if i<32:print(hex(k),v,inst.strip())
 print(sum(c.values()),f,bins.most_common(18))
