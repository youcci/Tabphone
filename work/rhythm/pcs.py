from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/machine/parallel.rs')
s=Path('rhythm/from-par.rs').read_text()
s=s.replace('            let old_pc = self.cpu.pc;', '''            let old_pc = self.cpu.pc;
            #[cfg(target_arch="wasm32")]
            {
                use std::cell::Cell;
                thread_local!{static TICK:Cell<u32>=const{Cell::new(1)};}
                TICK.with(|t|{
                   let v=t.get().wrapping_mul(1664525).wrapping_add(1013904223);
                   t.set(v);
                   if v>>24==0 {
                       let p=(old_pc & 0x0000_ffff_ffff_ffff)
                          | (u64::from(self.cpu.sys.el)<<48)
                          | ((self.interp==Next::Cold) as u64)<<49;
                       *PROFILE.lock().unwrap().entry(p).or_default()+=1;
                   }
                });
            }''',1)
p=Path('milestone/sample.py').read_text()
s+='\n'+p[p.index('static PROFILE:'):p.index('"""',p.index('static PROFILE:'))].replace('if *v>200000','if *v>=2')
src.write_text(s)
j=Path('stretch/printstat.py').read_text().replace('console.log(\'TRACE \'+Math.round(now),JSON.stringify(Array.from(r,Number)));', '''for(let j=0;j<r.length;j+=256)console.log('TRACE '+Math.round(now),JSON.stringify(Array.from(r.subarray(j,j+256),Number)));
    const o=Object.entries(machine.jitStats()||{});
    for(let i=0;i<o.length;i+=21)console.log('JIT '+i, JSON.stringify(Object.fromEntries(o.slice(i,i+21))));''')
Path('rhythm/make-app.py').write_text(j)
