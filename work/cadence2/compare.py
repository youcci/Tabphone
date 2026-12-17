exec(open('chron/stats.py').read().split('code=Path')[0])
src=Path('cadence2/release/translate.rs').read_text()
orig=Path('cadence2/initial.rs').read_text()
a=src.index('pub fn discover(')
b=src.index('/// Shared system regions',a)
assert src[:a]==orig[:a] and src[b:]==orig[orig.index('/// Shared system regions'):]
old=orig[a:orig.index('/// Shared system regions')].replace('pub fn discover(', 'fn old_discover(')
header=src[a:src.index('    if !pc.is_multiple_of(4)',a)]
wrap=header+'''
    let mut trace=Vec::with_capacity(80);
    let primary=new_discover(pc,sys,max,|at|{
        let word=fetch(at);
        trace.push((at,word));
        word
    });
    let group=if sys.map_or(0,|t|t.el)==0{0}else{4};
    let mut replay=|old:bool|{
        let mut i=0;
        let mut get=|at:u64|{
            assert_eq!(trace[i].0,at);
            i+=1;
            trace[i-1].1
        };
        let start=clock();
        let other=if old{old_discover(pc,sys,max,&mut get)}else{new_discover(pc,sys,max,&mut get)};
        let end=clock();
        assert_eq!(i,trace.len());
        compare(&primary,&other);
        PROFILE[group+1+usize::from(!old)].fetch_add(((end-start)*1000000.0+0.5)as u64,Relaxed);
    };
    let n=PROFILE[group].fetch_add(1,Relaxed);
    PROFILE[group+3].fetch_add(trace.len() as u64, Relaxed);
    replay(n%2==0);
    replay(n%2!=0);
    primary
}

#[link(wasm_import_module="vetro_host")]
unsafe extern "C"{fn now_ms()->f64;}
#[inline]
fn clock()->f64 {unsafe{now_ms()}}
use std::sync::atomic::{AtomicU64,Ordering::Relaxed};
static PROFILE:[AtomicU64;8]=[const{AtomicU64::new(0)};8];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_region_compare(i:usize)->u64{PROFILE[i].load(Relaxed)}
'''
compare='''
fn compare(a:&Option<(Region,Vec<u32>)>,b:&Option<(Region,Vec<u32>)>){
    match (a,b){
        (Some((a,x)),Some((b,y)))=>{
            assert_eq!(a.pc,b.pc);assert_eq!(a.sys,b.sys);
            assert_eq!(x,y);
            assert_eq!(a.bbs.len(),b.bbs.len());
            for (p,q) in a.bbs.iter().zip(&b.bbs){
                assert_eq!(p.pc,q.pc);
                assert_eq!(p.words,q.words);
                assert_eq!(p.insns,q.insns);
            }
        }
        (None,None)=>{}
        _=>panic!("region mismatch")
    }
}
'''
lab=base/'Vetro/crates/vetro-jit/src/translate.rs'
lab.write_text(src[:a]+wrap+compare+old+src[a:b].replace('pub fn discover(', 'fn new_discover(')+src[b:])
Path('cadence2/ref.rs').write_text(compare+old)
p=base/'app/worker.mjs'
s=p.read_text()
a='  if (now-lastTime<500) return;'
assert a in s
p.write_text(s.replace(a,a+"""
  console.log('TRACE '+JSON.stringify(Array.from({length:8},(_,i)=>Number(swaps.vetro_region_compare(i)))));"""))
