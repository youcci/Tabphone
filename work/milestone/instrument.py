from pathlib import Path
src=Path('Vetro/crates')
backup=Path('milestone/timing')
entries={}
for line in Path('milestone/layer-study/table64.txt').read_text().splitlines():
 addr,digest,n,method=line.split()
 key=method.split('::')[-1]
 if key.startswith(('set','add','_copyRender','commit','flush','insert','write','initWithKeyPath','remove','CA_copyRender')) and key not in ['setHidden:','setMasksToBounds:','setContentsScale:']:
  entries[addr]=digest
s=(backup/'sys.rs').read_text().replace('        PANEL_BEGIN\n','        '+' | '.join(entries)+' | PANEL_BEGIN\n')
(src/'vetro-jit/src/sys.rs').write_text(s)
s=(backup/'panel.rs').read_text()
s=s.replace('    if !matches!(pc, PANEL_BEGIN','''    if (0x1842d0000..0x185000000).contains(&pc) && cpu.pc == pc + 4 {
        record(cpu,bus,pc);
        return;
    }
    if !matches!(pc, PANEL_BEGIN''')
s+='''
static OBSERVED: Mutex<(Vec<u64>,Vec<u64>)>=Mutex::new((Vec::new(),Vec::new()));
#[unsafe(no_mangle)]
pub extern "C" fn vetro_layer_slice()->u64{
    let mut q=OBSERVED.lock().unwrap();
    let (a,b)=&mut *q;
    if a.is_empty(){return 0;}
    b.clear();std::mem::swap(a,b);
    (b.as_ptr() as u64)<<32 | b.len() as u64
}
fn record(cpu:&Cpu,bus:&mut impl SysBus,pc:u64){
    let sig=match pc {
''' + '\n'.join('        '+a+'=>'+h+'u64,' for a,h in entries.items())+'''
        _=>return
    };
    let mut code=[0;64];
    let regs=translation_regs(cpu);
    if read(bus,&regs,pc,&mut code).is_none() {return;}
    let hash=code.chunks_exact(4).fold(0xcbf29ce484222325u64,|h,w|(h^u32::from_le_bytes(w.try_into().unwrap()) as u64).wrapping_mul(0x100000001b3));
    if hash!=sig{return;}
    let v=&cpu.v;
    let mut a=[0u64;28];
    a[..12].copy_from_slice(&[pc,regs.ttbr0 & 0x0000fffffffff000,cpu.x[30]&0xffffffffff,cpu.x[0],cpu.x[2],cpu.x[3],v[0] as u64,v[1] as u64,v[2] as u64,v[3] as u64,SEEN.load(Ordering::Relaxed) as u64,cpu.sp]);
    let len=match pc {0x1842e3a94 | 0x1842e9e54=>128,0x18435a63c=>48,_=>0};
    if len!=0{
        let mut b=[0u8;128];
        if read(bus,&regs,cpu.x[2],&mut b[..len]).is_some(){
            for(i,w) in b.chunks_exact(8).enumerate(){a[12+i]=u64::from_le_bytes(w.try_into().unwrap());}
        }
    }
    let mut q=OBSERVED.lock().unwrap();
    if q.0.len()<28*4096{q.0.extend_from_slice(&a);}
}
'''
(src/'vetro-machine/src/panel.rs').write_text(s)
s=Path('milestone/variant.py').read_text().replace("  const steps=executed();\"\"\"","""  const view=swaps?.vetro_layer_slice?.();
  if(view){
   const list=new BigUint64Array(swaps.memory.buffer,Number((view>>32n)&0xffffffffn),Number(view&0xffffffffn));
   for(let i=0;i<list.length;i+=28)console.log('TRACE '+Math.round(now)+' '+list.slice(i,i+28).map(x=>x).reduce((a,b)=>a+' '+b.toString(16),'').trim());
  }
  const steps=executed();\"\"\"""")
Path('milestone/tracing.py').write_text(s)
