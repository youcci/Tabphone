from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs')
s=src.read_text().replace('        if unsafe { blend_over(self.pair.as_mut_ptr(), n, 5) } == 0 {','''        let original=self.pair[..40+bytes].to_vec();
        if unsafe { blend_over(self.pair.as_mut_ptr(), n, 5) } == 0 {''')
a=s.index('        self.commit(bus);',s.index('    fn matrix('))
s=s[:a]+'''        let mut bad=0;
        let half=|a:&[u8],i:usize|u16::from_le_bytes(a[i*2..i*2+2].try_into().unwrap()) as u64;
        for i in 0..n {
            use vetro_cpu::simd::fp::{Ctx,mul_add,H};
            let mut reference=Ctx::new(0);
            let mut wrong=false;
            for j in 0..4 {
                let mut v=half(&original,16+j);
                for k in 0..4{
                    v=mul_add(H,v,half(&original,k*4+j),half(&original,20+i*4+k),&mut reference);
                }
                wrong|=v!=half(&self.pair,4*i+j);
            }
            wrong|=word(&self.pair,bytes+4*i)!=reference.flags;
            if wrong {bad+=1;}
        }
        CASES.fetch_add(1,Ordering::Relaxed);
        PIXELS.fetch_add(n as u32,Ordering::Relaxed);
        BAD.fetch_add(bad,Ordering::Relaxed);
        if bad>0{return None;}
'''+s[a:]
s+="""
static CASES:AtomicU32=AtomicU32::new(0);
static PIXELS:AtomicU32=AtomicU32::new(0);
static BAD:AtomicU32=AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_check_insn(i:usize)->u32 {
    [&CASES,&PIXELS,&BAD][i].load(Ordering::Relaxed)
}
"""
assert 'let original=self.pair' in s
src.write_text(s)
s=Path('accel/stats.py').read_text().replace('evaluated,matched,verified,wrong','jobs,pixels,wrong').replace('length:4','length:3')
Path('accel/checkstats.py').write_text(s)
