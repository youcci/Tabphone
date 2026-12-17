from pathlib import Path
src=Path('pathentry/measure.py').read_text().replace('pathentry/','span/').replace('keys[:10]','keys[:4]')
exec(src)
p=Path('smooth/lab/Vetro/crates/vetro-machine/src/machine/parallel.rs')
s=p.read_text()
s=s.replace('    pub executed: u64,','    pub executed: u64,\n    track:[u64;32],').replace('            executed: 0,','            executed: 0,\n            track:[0;32],')
s=s.replace('                done += r.steps;', '''                let bin=if self.cpu.sys.el!=0 {20}else if self.cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000==0x55435000{0}else{10};
                self.track[bin]+=r.steps;
                if r.steps>0 {
                  self.track[bin+1]+=1;
                  self.track[bin+2+usize::from(r.steps>=32)+usize::from(r.steps>=256)]+=1;
                  if r.next==Next::Cold{self.track[bin+5]+=1;}
                  if r.next==Next::One{self.track[bin+6]+=1;}
                }else{self.track[bin+7+usize::from(r.next!=Next::Cold)]+=1;}
                done += r.steps;''')
s=s.replace('            let old_pc = self.cpu.pc;', '''            let bin=if self.cpu.sys.el!=0 {20}else if self.cpu.sys.ttbr0_el1&0x0000_ffff_ffff_f000==0x55435000{0}else{10};
            self.track[bin+9]+=1;
            let old_pc = self.cpu.pc;''')
s=s.replace('        board.cores.parallel_steps.fetch_add(', '        self.core.observe();\n        board.cores.parallel_steps.fetch_add(').replace('            cores.parallel_steps.fetch_add(done,','            core0.observe();\n            cores.parallel_steps.fetch_add(done,')
s+="""
static OBSERVED: [std::sync::atomic::AtomicU64;128]=[const{std::sync::atomic::AtomicU64::new(0)};128];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_observed()->*const std::sync::atomic::AtomicU64{
    OBSERVED.as_ptr()
}
impl ParCore{
 fn observe(&mut self){
   for (i,&v) in self.track.iter().enumerate(){OBSERVED[self.idx*32+i].store(v,Ordering::Relaxed);}
   OBSERVED[self.idx*32+31].store(self.executed,Ordering::Relaxed);
 }
}
"""
assert s.count('self.track[bin+9]')==1 and s.count('self.track[bin]+=')==1
p.write_text(s)
p=Path('smooth/lab/app/worker.mjs')
s=p.read_text().replace('  if(!recording)return;', '''  if(!recording)return;
  if(k==='start'||k==='events'&&args.includes(103)||k==='motion'||k==='swap'){
    const stats=Array.from(new BigUint64Array(swaps.memory.buffer,swaps.vetro_observed(),128),Number);
    console.log('TRACE '+JSON.stringify([performance.timeOrigin+performance.now(),0,executed(),'probe',k,...stats]));
  }''')
p.write_text(s)
