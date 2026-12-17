from pathlib import Path
src=Path('hinge/parallel.rs').read_text()
s=src.replace('    pub executed: u64,','    pub executed: u64,\n    sampled:[u64;32],').replace('            executed: 0,','            executed: 0,\n            sampled:[0;32],')
s=s.replace('                self.executed += r.steps;', '''                self.executed += r.steps;
                let who = self.domain();
                self.sampled[who]+=r.steps;
                self.sampled[who+8]+=1;''')
s=s.replace('            let ev = if self.interp == Next::Cold','''            let who=self.domain();
            self.sampled[who+16]+=1;
            if bridge {self.sampled[who+24]+=1;}
            let ev = if self.interp == Next::Cold''')
s=s.replace('        board.cores.parallel_steps.fetch_add(', '        self.core.observe();\n        board.cores.parallel_steps.fetch_add(').replace('            cores.parallel_steps.fetch_add(done,', '            core0.observe();\n            cores.parallel_steps.fetch_add(done,')
s+="""
static OBSERVED: [std::sync::atomic::AtomicU64;128]=[const{std::sync::atomic::AtomicU64::new(0)};128];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_observed()->*const std::sync::atomic::AtomicU64{
    OBSERVED.as_ptr()
}
impl ParCore{
 #[inline]
 fn domain(&self)->usize{
   if self.cpu.sys.el!=0 {return 0}
   match self.cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000 {
    0x55435000=>1,0x425ac000=>2,0x47677000=>3,0x55c32000=>4,0xcb481000=>5,0xd561b000=>6,_=>7
   }
 }
 fn observe(&self){
   for (i,&v) in self.sampled.iter().enumerate(){OBSERVED[self.idx*32+i].store(v,Ordering::Relaxed);}
 }
}
"""
Path('Vetro/crates/vetro-machine/src/machine/parallel.rs').write_text(s)
