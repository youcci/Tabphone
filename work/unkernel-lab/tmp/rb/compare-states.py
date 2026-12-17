from pathlib import Path
import json,subprocess
def tracekey(t):return json.dumps(t,sort_keys=True)
def known():
 check=Path('renderbox/check.mjs').read_text()
 js='const compare=false; const words=(v,offset,a)=>a.forEach((value,i)=>v.setUint32(offset+i*4,value,true));\n'+check[check.index('    async function make('):check.index('      await pipeline(cmd,label')]+'''
 const a=(p,n)=>Array.from({length:n},(_,i)=>v.getUint32(p+i*4,true));
 const param=p=>a(p,2)[1]?[[...a(a(p,1)[0],2),a(a(p,1)[0]+8,4)]]:[];
 console.log(JSON.stringify({label:vs+' + '+fs,vertex:param(64),fragment:param(72),
   links:[[],symbol?[[symbol,1,[],0,null,'custom_fn',95984]]:[]],
   slots:[128,168,208].map(p=>a(p,9)),state:a(96,5)}))
}
'''+''.join(line+'\n' for line in check.splitlines() if 'await make(' in line or 'imagePipe' in line or 'depthPipe' in line)
 return {tracekey(json.loads(ln)) for ln in subprocess.check_output(['node','--input-type=module','-'],input=js.encode()).decode().splitlines()}
if __name__=='__main__':
 states=known()
 s=set()
 for path in sorted(Path('tmp').glob('next-[de]?.log')):
  if path.name<'next-dk.log':continue
  for line in path.read_text(errors='ignore').splitlines():
   if line.startswith("RBTRACE "):s.add(tracekey(json.loads(line[8:])))
 for x in s-states:print('no test for',x)
 print(len(s&states),'of',len(s),'same slots, function names, links, constants and state')
