from pathlib import Path
src=Path('span/probe.py').read_text()
a=src.index("s=s.replace('                done += r.steps;'")
b=src.index("s=s.replace('        board.cores.parallel_steps",a)
src=src[:a]+src[b:]
exec('\n'.join(l for l in src.splitlines() if not l.startswith('assert s.count')))
p=Path('smooth/lab/Vetro/crates/vetro-machine/src/machine/parallel.rs')
s=p.read_text()
a='        let mut code = None;\n        while done < left {'
assert s.count(a)==1
s=s.replace(a,'''        let mut code = None;
        let mut previous:Option<(f64,usize,u64)>=None;
        while done < left {''')
a='                let r = jit.run(&mut self.cpu, &mut self.mmu, &mut phys, limit);'
assert s.count(a)==1
s=s.replace(a,'''                if let Some((end,bin,steps))=previous.take(){
                    let ns=elapsed(end,instant());
                    self.track[bin+4]+=1;
                    self.track[bin+5]+=ns.min(100_000);
                    self.track[bin+6]+=u64::from(ns>100_000);
                    self.track[bin+7]+=self.executed-steps;
                }
                let foreground=self.cpu.sys.el==0 && self.cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000==0x55435000;
                let sample=if foreground{
                    let seed=(self.track[30] as u32).wrapping_mul(1664525).wrapping_add(1013904223);
                    self.track[30]=u64::from(seed);
                    seed>>28==0
                }else{false};
                let (t0,t1)=if sample{(instant(),instant())}else{(0.,0.)};
                let r = jit.run(&mut self.cpu, &mut self.mmu, &mut phys, limit);
                if foreground {
                    let bin=if r.next==Next::Cold{if r.steps>0{0}else{8}}else{16};
                    self.track[bin]+=1;
                    self.track[24]+=r.steps;
                    if sample{
                        let end=instant();
                        let ns=elapsed(t1,end);
                        self.track[bin+1]+=1;
                        self.track[bin+2]+=ns.min(100_000);
                        self.track[bin+3]+=u64::from(ns>100_000);
                        self.track[25]+=elapsed(t0,t1).min(100_000);
                        self.track[26]+=ns;
                        previous=Some((end,bin,self.executed+r.steps));
                    }
                }''')
s+='''
#[link(wasm_import_module = "vetro_host")]
unsafe extern "C" { fn now_ms() -> f64; }
#[inline]
fn instant()->f64{unsafe{now_ms()}}
#[inline]
fn elapsed(a:f64,b:f64)->u64{ ((b-a)*1e6+0.5)as u64 }
'''
p.write_text(s)
