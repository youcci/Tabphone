from pathlib import Path
import collections,json,sys
sys.path.insert(0,'milestone/layer-study')
from q import lib,read,sp
pcs=collections.Counter()
for l in Path('stretch/'+sys.argv[1]+'.log').read_text().splitlines():
 if not(l.startswith('TRACE ') and '[' in l):continue
 q=json.loads(l.split(' ',2)[2])
 for a,v in zip(q[::2],q[1::2]):
  if a>>48==0 and lib(a) not in ('other','ikernel'):pcs[a]+=v
ops=collections.Counter()
for pc,v in pcs.most_common(1000):
 try:ops[read(pc,4)]+=v
 except:pass
x=ops.most_common(36)
asm=sp.check_output(['/opt/homebrew/opt/llvm/bin/llvm-mc','-triple=aarch64','-mattr=+v8.5a,+fullfp16,+dotprod,+bf16,+pauth','--disassemble'],input='\n'.join(' '.join(map(hex,k)) for k,v in x)+'\n',text=True,stderr=sp.DEVNULL).splitlines()
print('Total',sum(ops.values()))
for ((k,v),a) in zip(x,asm):print(v,a.strip().split()[0])
