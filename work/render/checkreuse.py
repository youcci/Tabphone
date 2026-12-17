from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs').read_text()
def seg(a,b):return src[src.index(a):src.index(b,src.index(a))]
s='''use std::cell::RefCell;
use std::sync::atomic::{AtomicU32,Ordering};
'''+seg("const LIMIT","pub fn counts")+seg("#[derive(Default)]\nstruct Scratch","fn qualified(")+seg("const OVER:","fn wide(")+seg("impl Scratch {","    fn resample(")+'''
}
fn simd(f:&mut[u8],_:&[u8],_:usize)->bool{f.fill(41);false}
fn expand_half(f:&mut[u8],_:usize){f.fill(42)}
fn pack_local(f:&mut[u8]){f.fill(44)}
fn sample_local(f:&mut[u8]){f.fill(43)}
unsafe fn blend_over(p:*mut u8,n:usize,op:u32)->u32 {
    unsafe { p.write_bytes(50+op as u8,n*4); }
    100
}
fn main(){
 let mut s=Scratch::default();
 let n=128;
 for op in [OVER,EXPAND,SAMPLE,PACK,MASK] {
   let bytes=n*match op{OVER=>8,EXPAND=>2,SAMPLE|MASK=>20,_=>4};
   let out=n*if op==PACK{2}else{4};
   let clean=vec![0;bytes.max(out)];
   let run=|s:&mut Scratch,modification:Option<usize>,want:u8|{
      s.pair.clone_from(&clean);
      if let Some(i)=modification{s.pair[i]=1;}
      s.process(op,n,n);
      assert!(s.pair[..out].iter().all(|&b|b==want));
   };
   let result=50+op as u8;
   run(&mut s,None,result);
   run(&mut s,None,result);
   // Byte 17 is outside all five hash samples. This is a deliberate collision.
   // Change the final source byte as well to test stale entries in other slots.
   for i in [17,bytes-1]{
    run(&mut s,Some(i),match op{OVER=>41,EXPAND=>42,SAMPLE|MASK=>43,_=>44});
    run(&mut s,None,result);
   }
 }
 assert_eq!(GPU.load(Ordering::Relaxed),5);
 assert_eq!(REUSED.load(Ordering::Relaxed),15);
 assert_eq!(LOCAL.load(Ordering::Relaxed),10);
 println!("All 5 operations, 15 exact hits and 10 modified-input misses passed.");
}
'''
Path('render/checkreuse.rs').write_text(s)
