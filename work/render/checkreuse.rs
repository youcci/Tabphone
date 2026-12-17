use std::cell::RefCell;
use std::sync::atomic::{AtomicU32,Ordering};
const LIMIT: usize = 1024 * 1024;
static GPU: AtomicU32 = AtomicU32::new(0);
static LOCAL: AtomicU32 = AtomicU32::new(0);
#[derive(Default)]
struct Scratch {
    pair: Vec<u8>,
    writes: Vec<(u64, usize)>,
    // Calibrate on a real tile per core and revisit after a workload change.
    min_gpu: [usize; 5],
    since_probe: [u32; 5],
    cooldown: [u32; 5],
    rows: Vec<u8>,
    tiles: Vec<Tile>,
}
thread_local! {static SCRATCH:RefCell<Scratch>=RefCell::new(Scratch::default());}

const OVER: usize = 0;
const EXPAND: usize = 1;
const SAMPLE: usize = 2;
const PACK: usize = 3;
const MASK: usize = 4;

#[derive(Default)]
struct Tile {
    signature: u32,
    visits: u16,
    input: Vec<u8>,
    result: Vec<u8>,
}
static REUSED: AtomicU32 = AtomicU32::new(0);
static REUSED_PIXELS: AtomicU32 = AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_tile_reuse() -> u64 {
    (u64::from(REUSED.load(Ordering::Relaxed)) << 32) | u64::from(REUSED_PIXELS.load(Ordering::Relaxed))
}

fn word(buf: &[u8], i: usize) -> u32 {
    u32::from_le_bytes(buf[i..i + 4].try_into().unwrap())
}
impl Scratch {
    // Each CPU has its own bounded tile cache. A sampled signature only
    // chooses a slot. Every input byte, including weights, must match a
    // previous GPU result before reuse. No guest pointers survive a call.
    fn process(&mut self, op: usize, n: usize, width: usize) -> bool {
        let units = if op == PACK { n / 2 } else { n };
        let source_size = if op == EXPAND { n * 2 } else { self.pair.len() };
        let cacheable = (64..=if matches!(op, SAMPLE | MASK) { 256 } else { 1024 }).contains(&n);
        let mut hot = false;
        let mut tile = None;
        if cacheable {
            if self.tiles.is_empty() {
                self.tiles.resize_with(5 * 256, Tile::default);
            }
            let mut k = source_size as u32;
            for j in [0, source_size / 4, source_size / 2, source_size * 3 / 4, source_size - 4] {
                k = (k ^ word(&self.pair, j)).wrapping_mul(0x9e3779b1).rotate_left(11);
            }
            let t = &mut self.tiles[op * 256 + (k >> 24) as usize];
            if t.signature == k {
                t.visits = t.visits.saturating_add(1);
                hot = t.visits >= 4;
                if t.input.as_slice() == &self.pair[..source_size] && t.result.len() == units * 4 {
                    self.pair[..units * 4].copy_from_slice(&t.result);
                    REUSED.fetch_add(1, Ordering::Relaxed);
                    REUSED_PIXELS.fetch_add(n as u32, Ordering::Relaxed);
                    return false;
                }
            } else {
                t.signature = k;
                t.visits = 1;
            }
            tile = Some(t);
        }
        if n >= 64 && self.min_gpu[op] != usize::MAX {
            self.since_probe[op] += 1;
            // Occasional hot-tile submissions can amortize readback
            // over repeated draws. Keep one-off small operations local.
            if n >= self.min_gpu[op]
                || self.since_probe[op] >= 8192
                || (hot && self.since_probe[op] >= self.cooldown[op])
            {
                self.since_probe[op] = 0;
                // Non-premultiplied input can set FPSR.QC on vector
                // saturation and must use the exact SIMD path instead.
                if op != OVER
                    || self.pair[..n * 4]
                        .chunks_exact(4)
                        .all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3])
                {
                    if let Some(t) = tile.as_mut() {
                        t.input.clear();
                        t.input.extend_from_slice(&self.pair[..source_size]);
                        t.result.clear();
                    }
                    // SAFETY: packed jobs provide 8 bytes per output word
                    // for over/pack, 4 for expand and 20 for sampling.
                    let micros = unsafe { blend_over(self.pair.as_mut_ptr(), units, op as u32) } as usize;
                    if micros != 0 {
                        self.min_gpu[op] = micros.saturating_mul(128).clamp(128, LIMIT);
                        self.cooldown[op] = micros.clamp(256, 8192) as u32;
                        if let Some(t) = tile {
                            t.result.extend_from_slice(&self.pair[..units * 4]);
                        }
                        GPU.fetch_add(1, Ordering::Relaxed);
                        return false;
                    }
                    self.min_gpu[op] = usize::MAX;
                }
            }
        }
        LOCAL.fetch_add(1, Ordering::Relaxed);
        match op {
            OVER => {
                let (f, b) = self.pair.split_at_mut(4 * n);
                return simd(f, b, width);
            }
            EXPAND => expand_half(&mut self.pair, n),
            PACK => pack_local(&mut self.pair),
            SAMPLE | MASK => sample_local(&mut self.pair),
            _ => unreachable!(),
        }
        false
    }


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
      println!("{op} {modification:?} {} {want} gpu {} reused {}",s.pair[0],GPU.load(Ordering::Relaxed),REUSED.load(Ordering::Relaxed));
      assert!(s.pair[..out].iter().all(|&b|b==want),"op {} change {:?} got {} want {}",op,modification,s.pair[0],want);
   };
   let result=50+op as u8;
   run(&mut s,None,result);
   run(&mut s,None,result);
   // Byte 17 is outside all five hash samples. This is a deliberate collision.
   // Change the final source byte as well to test stale entries in other slots.
   for i in [17,bytes-5]{
    run(&mut s,Some(i),match op{OVER=>41,EXPAND=>42,SAMPLE|MASK=>43,_=>44});
    run(&mut s,None,result);
   }
 }
 assert_eq!(GPU.load(Ordering::Relaxed),5);
 assert_eq!(REUSED.load(Ordering::Relaxed),15);
 assert_eq!(LOCAL.load(Ordering::Relaxed),10);
 println!("All 5 operations, 15 exact hits and 10 modified-input misses passed.");
}
