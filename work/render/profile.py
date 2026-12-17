from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs')
s=src.read_text().replace('        let mut gpu = false;', '''        let k = op*40+(n.ilog2() as usize).min(19);
        HIST[k].fetch_add(1,Ordering::Relaxed);
        HIST[k+20].fetch_add(n as u32,Ordering::Relaxed);
        let mut gpu = false;''')
src.write_text(s+'''
static HIST:[AtomicU32;80]=[const { AtomicU32::new(0) };80];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_blend_hist(i:usize)->u32 {HIST[i].load(Ordering::Relaxed)}
''')
p=Path('app/worker.mjs')
p.write_text(p.read_text().replace('jitOptions.batch);','jitOptions.batch,{names:true});').replace('      lastCounts=c;',"""      log+='[blends] '+Array.from({length:80},(_,i)=>swaps.vetro_blend_hist(i)).join(',')+'\\n';
      lastCounts=c;"""))
p=Path('Vetro/crates/vetro-jit/src/sys.rs')
p.write_text(p.read_text().replace('        assert!(cfg.batch >= 1);','        let cfg=SysJitConfig{names:true,..cfg};\n        assert!(cfg.batch >= 1);'))
