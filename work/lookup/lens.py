from pathlib import Path
src=Path('relay/trace')
for f in ['Vetro/crates/vetro-machine/src/machine/parallel.rs','Vetro/crates/vetro-jit/src/translate.rs','Vetro/crates/vetro-jit/src/state.rs','app/display.mjs','app/worker.mjs']:
 (src/f).write_bytes(Path(f).read_bytes())
f='Vetro/crates/vetro-jit/src/sys.rs'
s=Path(f).read_text().replace('            | QC_DISTANCE','            | 0x1845b2e60\n            | QC_DISTANCE')
(src/f).write_text(s)
f='Vetro/crates/vetro-machine/src/blend.rs'
s=Path(f).read_text().replace('    if entry == QC_DISTANCE {','''    if entry == 0x1845b2e60 {
        let n=cpu.x[3];
        let mut scale=[0u8;4];
        if read(bus,&regs,cpu.x[4],&mut scale).is_none()||n>0x4000{return}
        let mut h=PROFILE.lock().unwrap();
        let mask=(1u64<<48)-1;
        *h.entry(n).or_default()+=1;
        let mut meta=vec![cpu.fpcr as u64,cpu.fpsr as u64,u32::from_le_bytes(scale) as u64,
               u64::from(cpu.x[0]==cpu.x[1])+2*u64::from(cpu.x[0]==cpu.x[2]),
               (cpu.x[0]|cpu.x[1]|cpu.x[2]|cpu.x[4])&3,
               cpu.x[30],cpu.x[8],cpu.x[9]];
        for r in [0,1,2,3,4,5,6,7,16,17,18]{meta.push(cpu.v[r] as u64&0xffff_ffff);meta.push(cpu.v[r]as u64>>32);}
        for (i,key) in meta.into_iter().enumerate(){*h.entry(((i as u64+1)<<48)|(key&mask)).or_default()+=n;}
        return;
    }
    if entry == QC_DISTANCE {''')
p=Path('milestone/sample.py').read_text()
s+='\n'+p[p.index('static PROFILE:'):p.index('"""',p.index('static PROFILE:'))].replace('if *v>200000','if *v>=1')
(src/f).write_text(s)
f='app/worker.mjs'
s=Path(f).read_text().replace('  const steps=executed();',"""  const packet=swaps?.vetro_steps_by_root();
  if(packet){
    const r=new BigUint64Array(swaps.memory.buffer,Number(BigInt.asUintN(32,packet>>32n)),Number(packet&0xffffffffn));
    console.log('TRACE '+Math.round(now),JSON.stringify(Array.from(r,String)));
  }
  const steps=executed();""")
(src/f).write_text(s)
f='lookup/lens-report.py'
s=Path('curve/report.py').read_text().replace('curve/sample.log','lookup/lens.log').replace('range(8)','range(31)').replace('if i not in (3,4):','if i>=0:').replace('tag=a>>48','a=int(a);v=int(v);tag=a>>48')
s+='\nprint([(n,sum(k*v for k,v in h[0].items()if k>=n),sum(v for k,v in h[0].items()if k>=n))for n in (1,32,64,128,256)])\n'
Path(f).write_text(s)
