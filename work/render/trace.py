from src import *
hook(items)
p=src/'vetro-machine/src/blend.rs'
s=Path('render/blend.rs').read_text()
s=s.replace('    if let Some(qc) =', '''    trace(cpu,bus,&regs,entry);
    if entry!=VIMAGE_OVER && entry!=VIMAGE_EXPAND {return;}
    if let Some(qc) =''')
p.write_text(s+'''
static HIST:[AtomicU32;3000]=[const { AtomicU32::new(0) };3000];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_blend_hist(i:usize)->u32 {HIST[i].load(Ordering::Relaxed)}
fn trace(cpu:&Cpu,bus:&mut impl SysBus,regs:&TranslationRegs,entry:u64){
    let Some(idx)=['''+','.join(map(str,list(items.values())+[0x247c1a6d8,0x247a7e3b8]))+'''].iter().position(|&x|x==entry) else{return;};
    let mut meta=[0u8;68];
    if read(bus,regs,cpu.x[0],&mut meta).is_none(){return;}
    let mut img=[0u8;40];
    let ptr=u64::from_le_bytes(meta[..8].try_into().unwrap());
    if idx<6 && read(bus,regs,ptr,&mut img).is_none(){return;}
    let word=|i:usize|u32::from_le_bytes(meta[i..i+4].try_into().unwrap());
    let field=|i:usize|u32::from_le_bytes(img[i..i+4].try_into().unwrap());
    let base=idx*320;
    let n=if idx<6{cpu.x[1] as u32}else{word(16)*word(8)};
    let num=HIST[base].fetch_add(1,Ordering::Relaxed) as usize;
    HIST[base+1].fetch_add(n,Ordering::Relaxed);
    HIST[base+2+n.max(1).ilog2().min(14) as usize].fetch_add(1,Ordering::Relaxed);
    let at=if num<10{num}else if num>=3000&&num<3010{num-2990}else{return;};
    let values=if idx<6{[cpu.x[30] as u32,n,word(52),word(56),word(60),word(64),field(8),field(12),field(16),field(32),field(36),field(0),cpu.x[2] as u32,cpu.x[0] as u32]}else{[cpu.x[30] as u32,n,word(16),word(8),word(24),word(0),cpu.x[0] as u32,cpu.x[1] as u32,cpu.x[2] as u32,cpu.v[0] as u32,cpu.v[1] as u32,cpu.fpcr,cpu.fpsr,0]};
    for (i,v) in values.iter().enumerate(){HIST[base+20+at*14+i].store(*v,Ordering::Relaxed);}
}
''')
p=Path('app/worker.mjs')
p.write_text(Path('render/prior/worker.mjs').read_text().replace('      lastCounts=c;',"""      for(let j=0;j<9;j++){
        const a=Array.from({length:320},(_,i)=>swaps.vetro_blend_hist(320*j+i));
        if(!a[0])continue;
        console.log('PX',j,'stats',a.slice(0,17).join(','));
        for(let r=0;r<20;r+=4)console.log('PX',j,r,a.slice(20+14*r,20+14*(r+4)).join(','));
      }
      lastCounts=c;"""))
