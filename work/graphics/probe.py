from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-jit/src/sys.rs'
s=p.read_text().replace('pub const PANEL_BEGIN:', 'pub const VIMAGE_OVER: u64 = 0x247c1a6d4;\npub const PANEL_BEGIN:').replace('matches!(a,PANEL_BEGIN|PANEL_CHANGED)','matches!(a,PANEL_BEGIN|PANEL_CHANGED|VIMAGE_OVER)')
p.write_text(s)
p=src/'vetro-machine/src/machine/parallel.rs'
s=p.read_text().replace('vetro_jit::sys::PANEL_CHANGED)','vetro_jit::sys::PANEL_CHANGED | vetro_jit::sys::VIMAGE_OVER)')
p.write_text(s)
p=src/'vetro-machine/src/panel.rs'
s=p.read_text().replace('    if pc==PANEL_BEGIN {','''    if pc==vetro_jit::sys::VIMAGE_OVER {
        trace(cpu,bus,&regs);
    }else if pc==PANEL_BEGIN {''')
p.write_text(s+'''
static HIST:[AtomicU32;20]=[const { AtomicU32::new(0) };20];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_blend_hist(i:usize)->u32 {HIST[i].load(Ordering::Relaxed)}
fn trace(cpu:&Cpu,bus:&mut impl SysBus,regs:&TranslationRegs){
    HIST[0].fetch_add(1,Ordering::Relaxed);
    let mut code=[0;0x25c];
    if read(bus,regs,vetro_jit::sys::VIMAGE_OVER,&mut code).is_none() || code.iter().fold(0xcbf29ce484222325u64,|h,b|(h^u64::from(*b)).wrapping_mul(0x100000001b3))!=0x62bfa955761c257c {return;}
    let mut meta=[0u8;32];
    if read(bus,regs,cpu.x[2],&mut meta).is_none(){return;}
    let wide=|i:usize|u64::from_le_bytes(meta[i..i+8].try_into().unwrap());
    let (w,h)=(wide(16),wide(8));
    let n=w.saturating_mul(h);
    HIST[(n.max(1).ilog2() as usize+1).min(19)].fetch_add(1,Ordering::Relaxed);
}
''')
p=Path('app/worker.mjs')
s=p.read_text().replace('      lastCounts=c;',"""      log+='[blends] '+Array.from({length:20},(_,i)=>swaps.vetro_blend_hist(i)).join(',')+'\\n';
      lastCounts=c;""")
p.write_text(s)
