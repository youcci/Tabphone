from pathlib import Path
exec(Path('chron/stats.py').read_text().split('code=Path')[0])
exec(Path('ahead/sample.py').read_text())
exec('keys='+Path('chron/probe.py').read_text().split('keys=')[1].split('Path(\'chron/keys\')')[0])
code=','.join(labels[k]+'=>'+str(i) for i,k in enumerate(keys) if i in (10,11,14,15))
p=Path('smooth/lab/Vetro/crates/vetro-jit/src/translate.rs')
s=Path('Vetro/crates/vetro-jit/src/translate.rs').read_text()
s=s.replace('        t.bb(bb, multi);','''        if r.sys.is_some_and(|s| s.el==0&&s.fp)&&bb.max_steps()!=0{
            let tag=match bb.pc{'''+code+''',_=>31};
            if tag<31{
                t.simd=true;
                let p=area::PROBE;
                let f=&mut t.f;
                f.local_get(L_STATE).i64_load(off::TTBR0).i64_const(0xfffff000).op(op::I64_AND);
                f.i64_const(0x55435000).op(op::I64_EQ).if_(BLOCK_EMPTY);
                f.local_get(L_STATE).local_get(L_STATE).i32_load(p+4).local_tee(t32(0));
                f.i32_const(8191).op(op::I32_AND).i32_const(6).op(op::I32_SHL).op(op::I32_ADD).local_set(t32(1));
                f.local_get(t32(1)).i64_const(tag).i64_store(p+16);
                f.local_get(t32(1));
                t.get_x(0);
                let f=&mut t.f;
                f.i64_store(p+24);
                for i in 0..4{
                    f.local_get(t32(1)).local_get(L_STATE).i64_load(off::V+i*16).i64_store(p+32+i*8);
                }
                f.local_get(L_STATE).local_get(t32(0)).i32_const(1).op(op::I32_ADD).i32_store(p+4);
                f.end();
            }
        }
        t.bb(bb, multi);''')
p.write_text(s)
exec(Path('chron/watch.py').read_text())
p=Path('smooth/lab/app/worker.mjs')
s=p.read_text().replace('let recording=false;', '''let recording=false;
let prev,done;
function takeValues(init=false){
  if(!recording||done&&!init||!swaps)return;
  if(init){prev=[0,0,0,0];done=false;}
  const buf=swaps.memory.buffer;
  const slots=new Uint32Array(buf,swaps.vetro_observed(),4);
  const hits=[];
  for(let i=0;i<4;i++){
    const at=Atomics.load(slots,i);
    if(!at)continue;
    const ring=new BigUint64Array(buf,at+16,65536),f=new Float64Array(buf,at+16,65536);
    const n=Atomics.load(new Uint32Array(buf,at,2),1);
    if(init)prev[i]=n;
    if(n-prev[i]>8192)throw Error('ring overflow');
    while(prev[i]<n){
      const offset=(prev[i]++%8192)*8;
      const k=Number(ring[offset]),id=Number(ring[offset+1]);
      const fields=k===11?2:k===14?1:4;
      hits.push([k,id,...Array.from(f.subarray(offset+2,offset+2+fields),v=>+v.toFixed(5))]);
    }
  }
  if(hits.length)self.tick('props',hits);
}
''').replace('      recording=true;','      recording=true;takeValues(true);').replace('      const geometry=motion.take(swaps);','      takeValues();const geometry=motion.take(swaps);').replace(" if(m.type==='motion'&&m.values)self.tick('motion',m.expanding?'open':'close');"," if(m.type==='motion'&&m.values){self.tick('motion',m.expanding?'open':'close');done=true;}")
p.write_text(s)
p=Path('smooth/lab/app/motion.mjs')
s=p.read_text().replace("      if(raw[i]<100)","      if(raw[i]===4&&raw[i+1]===0x55435000)self.tick('pose',...raw.subarray(i+2,i+8));\n      if(raw[i]<100)")
p.write_text(s)
