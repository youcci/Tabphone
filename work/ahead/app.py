from pathlib import Path
src=Path('lookup/app.py').read_text().replace('relay/trace/app','smooth/lab/app').replace('lookupstats','ahead').replace("lookup/phase.mjs","ahead/phase.mjs")
src=src.replace('function send(message,transfer=[]){','''const prev=new Uint32Array(4);
function take(){
  const p=new Uint32Array(swaps.memory.buffer,swaps.vetro_observed(),4);
  const a=[];
  for(let i=0;i<4;i++){
    const at=Atomics.load(p,i);
    if(!at)continue;
    const ring=new BigUint64Array(swaps.memory.buffer,at+16,65536);
    const n=Atomics.load(new Uint32Array(swaps.memory.buffer,at,2),1);
    if(n-prev[i]>65536)throw Error('Profile sample overflow');
    while(prev[i]<n)a.push(Atomics.load(ring,prev[i]++%65536).toString(16));
  }
  return a;
}
function send(message,transfer=[]){''').replace('Array.from(new BigUint64Array(swaps.memory.buffer,swaps.vetro_observed(),128),Number)','take()')
src=src.replace("console.log('COUNTERS',kind,JSON.stringify([input,moves[0],moves.at(-1),final].map(t=>t?.stats)));","""if(input&&moves[0]&&final)for(const [stage,b,e]of [[0,input,moves[0]],[1,moves[0],final]]){
            if(e.at>b.at){
              const hist={};
              for(const t of list)if(t.at>b.at&&t.at<=e.at&&t.stats)for(const pc of t.stats)hist[pc]=(hist[pc]||0)+1;
              console.log('SAMPLE',kind,stage,JSON.stringify(hist));
            }
          }""")
exec(src)
