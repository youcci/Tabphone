from pathlib import Path
src=Path('span/why.py').read_text()
exec(src[:src.index("s=s.replace('                self.cache.missed")])
s+='''\n#[link(wasm_import_module = "vetro_host")]
unsafe extern "C" { fn now_ms() -> f64; }
#[inline]
fn instant()->f64{ unsafe{ now_ms() } }
#[inline]
fn duration(a:f64,b:f64)->u64{ ((b-a)*1e6+0.5)as u64 }
'''
a=s.index('        self.cache.stats.calls += 1;',s.index('    pub fn run(&mut self, cpu:'))
b=s.index('    fn switch_regime',a)
r=s[a:b]
def sub(a,b,n=1):
 global r
 assert r.count(a)==n,a
 r=r.replace(a,b)
sub('        self.cache.stats.calls += 1;', '''        let fg=cpu.sys.el==0 && cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000==0x55435000;
        let sample=if fg {
            let t=&mut self.cache.stats.targets;
            let seed=(t[30] as u32).wrapping_mul(1664525).wrapping_add(1013904223);
            t[30]=u64::from(seed);
            t[29]+=1;
            seed>>28==0
        }else{false};
        let (mark,begin)=if sample{(instant(),instant())}else{(0.,0.)};
        let mut points=[0.0;6];
        let mut touched=false;
        let mut first=true;
        self.cache.stats.calls += 1;''')
sub('        let mut pc = cpu.pc;', '''        let mut pc = cpu.pc;
        if sample{points[0]=instant();}''')
sub('                        JitState::enter(m, at, cpu, ctx, budget - done);','''                        if sample{points[1]=instant();}
                        JitState::enter(m, at, cpu, ctx, budget - done);
                        if sample{points[2]=instant();}''')
sub('                    match self.dispatch(cpu, mmu, phys, &regs, el, fl, time, done, &mut pc) {','''                    if touched{first=false;}
                    let flow=self.dispatch(cpu, mmu, phys, &regs, el, fl, time, done, &mut pc);
                    if sample{points[3]=instant();}
                    touched=true;
                    match flow {''')
sub('            let w = match look {','''            let w = match look {''')
sub('                    match self.install(pc, fl, sys, pa, phys) {','''                    let mark_install=if fg{instant()}else{0.};
                    let installed=self.install(pc, fl, sys, pa, phys);
                    if fg{
                        let ns=duration(mark_install,instant());
                        self.cache.stats.targets[24]+=1;
                        self.cache.stats.targets[25]+=ns;
                        self.cache.stats.targets[26]+=ns.min(100_000);
                    }
                    match installed {''')
sub('            let m = self.engine.memory();\n            self.cache.install_jc', '''            first=false;
            let m = self.engine.memory();
            self.cache.install_jc''')
sub('''        if in_jit {
            JitState::leave(self.engine.memory(), at, cpu);
        }
        match next {''','''        if sample{points[4]=instant();}
        if in_jit {
            JitState::leave(self.engine.memory(), at, cpu);
        }
        if fg && first && touched && in_jit{
            let end=if sample{instant()}else{0.};
            let t=&mut self.cache.stats.targets;
            let i=if next==Next::Cold{0}else{12};
            t[i]+=1;t[i+1]+=done;
            if sample{
                t[i+2]+=1;
                t[i+3]+=duration(mark,begin).min(100_000);
                points[5]=end;
                let mut start=begin;
                for (j,&v) in points.iter().enumerate(){
                    let ns=duration(start,v);
                    t[i+4+j]+=ns.min(100_000);
                    t[i+10]+=u64::from(ns>100_000);
                    start=v;
                }
            }
        }
        match next {''')
s=s[:a]+r+s[b:]
p.write_text(s)
