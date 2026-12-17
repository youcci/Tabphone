from pathlib import Path
exec(Path('chron/stats.py').read_text().split("a=s.index('    fn aligned_hit")[0])
exec(Path('chron/probe.py').read_text().split('keys=')[1].split('labels={}')[0].join(['keys=','']))
exec('labels={}'+Path('chron/probe.py').read_text().split('labels={}')[1].split('Path(\'chron/keys\')')[0])
code=','.join(labels[k]+'=>'+str(i) for i,k in enumerate(keys))
s=s.replace('    inc(f,29,1);','').replace('        t.bb(bb, multi);','''        if r.sys.is_some_and(|s| s.el==0)&&bb.max_steps()!=0{
            let tag=match bb.pc{'''+code+''',_=>31};
            if tag<31{
                let f=&mut t.f;
                f.local_get(L_STATE).i64_load(off::TTBR0).i64_const(0xfffff000).op(op::I64_AND);
                f.i64_const(0x55435000).op(op::I64_EQ).if_(BLOCK_EMPTY);
                inc(f,tag,1);
                f.end();
            }
        }
        t.bb(bb, multi);''')
p.write_text(s)
exec(Path('chron/watch.py').read_text())
p=Path('smooth/lab/app/worker.mjs')
s=p.read_text().replace('let recording=false;', '''let recording=false;
let prev,seen;
function takeCounts(init=false){
  if(!recording||!swaps)return;
  if(init){seen=new Set();prev=[];}
  const values=new BigUint64Array(swaps.memory.buffer,swaps.vetro_observed(),128);
  const hits=[];
  for(let i=0;i<16;i++){
    if(seen.has(i))continue;
    const value=Number(values[i]+values[32+i]+values[64+i]+values[96+i]);
    if(init)prev[i]=value;
    else if(value>prev[i]){seen.add(i);hits.push(100+i);}
  }
  if(hits.length)self.tick('events',...hits);
}
''').replace('      recording=true;','      recording=true;takeCounts(true);').replace('      const geometry=motion.take(swaps);','      takeCounts();const geometry=motion.take(swaps);')
p.write_text(s)
