// Fixed-point span sampling as performed by the QuartzCore color and
// coverage-mask leaves. Each packet stores four neighbors and two 8-bit
// fractions. Mask coverage is broadcast into all four channels.
const SAMPLE: usize=2;
const PACK: usize=3;
const MASK: usize=4;

#[derive(Default)]
struct Tile {
    signature: u32,
    visits: u16,
    input: Vec<u8>,
    result: Vec<u8>,
}
static REUSED: AtomicU32=AtomicU32::new(0);
static REUSED_PIXELS: AtomicU32=AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_tile_reuse()->u64{
    (u64::from(REUSED.load(Ordering::Relaxed))<<32) | u64::from(REUSED_PIXELS.load(Ordering::Relaxed))
}

fn word(buf:&[u8],i:usize)->u32 {
    u32::from_le_bytes(buf[i..i+4].try_into().unwrap())
}
fn wide(buf:&[u8],i:usize)->u64 {
    u64::from_le_bytes(buf[i..i+8].try_into().unwrap())
}
fn sample_local(data:&mut [u8]) {
    // The guest rounds after the vertical interpolation, then again
    // after the horizontal one. A signed shift also handles falling ramps.
    for i in 0..data.len()/20 {
        let p=i*20;
        let x=data[p+16] as i32;
        let y=data[p+17] as i32;
        let mix=|a:i32,b:i32,w:i32| a+(((b-a)*w+128)>>8);
        let mut out=[0;4];
        for c in 0..4 {
            let at=|o:usize| i32::from(data[p+o+c]);
            out[c]=mix(mix(at(0),at(8),y),mix(at(4),at(12),y),x) as u8;
        }
        data[i*4..i*4+4].copy_from_slice(&out);
    }
}

// Binary32 to half, finite range only. Validate separately so a rejected
// value leaves the entire tile and the guest FPSR untouched.
fn half_word(x:u32)->u16{
    let sign=((x>>16)&0x8000) as u16;
    let v=x&0x7fffffff;
    let e=v>>23;
    let mag=if e<102 {0}
    else if e>112 {(v-0x38000000+4095+((v>>13)&1))>>13}
    else {
        let m=(v&0x7fffff)|0x800000;
        let k=126-e;
        (m+((1<<(k-1))-1)+((m>>k)&1))>>k
    };
    sign | mag as u16
}
fn validate_f32(data:&[u8])->Option<bool>{
    let mut inexact=false;
    for b in data.chunks_exact(4){
        let mag=word(b,0)&0x7fffffff;
        if mag>0x477fe000 {return None;}
        let e=mag>>23;
        if mag!=0 && e==0 {return None;}
        inexact |= if e<103 {mag!=0} else {mag & ((1u32<<((126u32.saturating_sub(e)).max(13)))-1)!=0};
    }
    Some(inexact)
}
fn pack_local(data:&mut [u8]){
    for i in 0..data.len()/4 {
        let bits=half_word(word(data,4*i));
        data[2*i..2*i+2].copy_from_slice(&bits.to_le_bytes());
    }
}

struct Axis {
    first:i64, step:i64, last:i64, clamp:bool,
}
impl Axis {
    fn new(pos:u32, step:u32, bound:u32, clamp:bool, n:usize)->Option<Self>{
        if bound>0x7ffe_ffff {return None;}
        let first=pos as i32 as i64-32768;
        let step=step as i32 as i64;
        let end=first+(n as i64-1)*step;
        let last=i64::from(bound);
        if first.min(end)<i32::MIN as i64 || first.max(end)+65536>i32::MAX as i64 {return None;}
        if !clamp && (first.min(end)<0 || first.max(end)+65536>last){return None;}
        Some(Self{first,step,last,clamp})
    }
    fn at(&self,i:usize)->(usize,usize,u8){
        let a=self.first+self.step*i as i64;
        let limit=|v:i64| if self.clamp{v.clamp(0,self.last)} else {v};
        let lo=limit(a);
        ((lo>>16) as usize,(limit(a+65536)>>16) as usize,(lo>>8) as u8)
    }
}

impl Scratch {
    // Each CPU has its own bounded tile cache. A sampled signature only
    // chooses a slot. Every input byte, including weights, must match a
    // previous GPU result before reuse. No guest pointers survive a call.
    fn process(&mut self,op:usize,n:usize,width:usize)->bool{
        let units=if op==PACK {n/2}else{n};
        let source_size=if op==1{n*2}else{self.pair.len()};
        let cacheable=(64..=1024).contains(&n);
        let mut hot=false;
        let mut tile=None;
        if cacheable {
            if self.tiles.is_empty(){self.tiles.resize_with(5*256,Tile::default);}
            let mut k=source_size as u32;
            for j in [0,source_size/4,source_size/2,source_size*3/4,source_size-4] {
                k=(k^word(&self.pair,j)).wrapping_mul(0x9e3779b1).rotate_left(11);
            }
            let t=&mut self.tiles[op*256+(k>>24) as usize];
            if t.signature==k{
                t.visits=t.visits.saturating_add(1);
                hot=t.visits>=4;
                if t.input.as_slice()==&self.pair[..source_size] && t.result.len()==units*4{
                    self.pair[..units*4].copy_from_slice(&t.result);
                    REUSED.fetch_add(1,Ordering::Relaxed);
                    REUSED_PIXELS.fetch_add(n as u32,Ordering::Relaxed);
                    return false;
                }
            }else{
                t.signature=k;
                t.visits=1;
            }
            tile=Some(t);
        }
        if n>=64 && self.min_gpu[op]!=usize::MAX {
            self.since_probe[op]+=1;
            // Occasional hot-tile submissions can amortize readback
            // over repeated draws. Keep one-off small operations local.
            if n>=self.min_gpu[op] || self.since_probe[op]>=8192 ||
                (hot && self.since_probe[op]>=self.cooldown[op]){
                self.since_probe[op]=0;
                // Non-premultiplied input can set FPSR.QC on vector
                // saturation and must use the exact SIMD path instead.
                if op!=0 || self.pair[..n*4].chunks_exact(4).all(|p|p[0]<=p[3] && p[1]<=p[3] && p[2]<=p[3]){
                    if let Some(t)=tile.as_mut(){
                        t.input.clear();
                        t.input.extend_from_slice(&self.pair[..source_size]);
                        t.result.clear();
                    }
                    // SAFETY: packed jobs provide 8 bytes per output word
                    // for over/pack, 4 for expand and 20 for sampling.
                    let micros=unsafe{blend_over(self.pair.as_mut_ptr(),units,op as u32)} as usize;
                    if micros!=0{
                        self.min_gpu[op]=micros.saturating_mul(128).clamp(128,LIMIT);
                        self.cooldown[op]=micros.clamp(128,8192) as u32;
                        if let Some(t)=tile{
                            t.result.extend_from_slice(&self.pair[..units*4]);
                        }
                        GPU.fetch_add(1,Ordering::Relaxed);
                        return false;
                    }
                    self.min_gpu[op]=usize::MAX;
                }
            }
        }
        LOCAL.fetch_add(1,Ordering::Relaxed);
        match op{
            0=>{let(f,b)=self.pair.split_at_mut(4*n);return simd(f,b,width);}
            1=>expand_half(&mut self.pair,n),
            PACK=>pack_local(&mut self.pair),
            SAMPLE|MASK=>sample_local(&mut self.pair),
            _=>unreachable!(),
        }
        false
    }

    fn resample(&mut self,cpu:&Cpu,bus:&mut MmuBus<impl SysPhys>,regs:&TranslationRegs,entry:u64)->Option<u32>{
        let n=cpu.x[1] as u32 as usize;
        if !(1..=4096).contains(&n) || cpu.x[30]!=0x1845afc8c || !qualified(bus,regs,entry){return None;}
        let mask=matches!(entry,QC_MASK_ROW|QC_MASK_AFFINE|QC_MASK_EDGE);
        let edge=matches!(entry,QC_RGB_EDGE|QC_MASK_EDGE);
        let affine=matches!(entry,QC_RGB_AFFINE|QC_MASK_AFFINE);
        let mut params=[0;68];
        read(bus,regs,cpu.x[0],&mut params)?;
        let mut img=[0;40];
        read(bus,regs,wide(&params,0),&mut img)?;
        let (base,pitch)=(wide(&img,0),wide(&img,16));
        let bpp=if mask{1}else{4};
        let x=Axis::new(word(&params,52),word(&params,56),word(&img,32),edge,n)?;
        let y=Axis::new(word(&params,60),if affine{word(&params,64)}else{0},word(&img,36),edge,n)?;
        let src_len=(y.last as u64>>16)+1;
        if base==0 || pitch>1<<24 || pitch<((x.last as u64>>16)+1)*bpp as u64 ||
            base.checked_add(src_len*pitch)?>1<<48 {return None;}
        let dst=cpu.x[2];
        if dst==0 || dst.checked_add(4*n as u64)?>1<<48 || (dst<base+src_len*pitch && base<dst+4*n as u64){return None;}
        let d=Image{base:dst,pitch:4*n as u64,width:n,height:1};
        destination(bus,regs,&d,&mut self.writes,4)?;
        self.pair.resize(n*20,0);
        // Flat scanlines need two contiguous reads. For an affine
        // transform, gather just the two neighbors on each source row.
        let mut left=0;
        let mut bytes=0;
        if y.step==0 {
            let a=x.at(0);
            let b=x.at(n-1);
            left=a.0.min(b.0);
            bytes=(a.1.max(b.1)+1-left)*bpp;
            if bytes>65536{return None;}
            self.rows.resize(2*bytes,0);
            let (top,bottom,_)=y.at(0);
            for (j,row) in [top,bottom].into_iter().enumerate(){
                read(bus,regs,base+row as u64*pitch+(left*bpp) as u64,&mut self.rows[j*bytes..(j+1)*bytes])?;
            }
        }
        for (i,p) in self.pair.chunks_exact_mut(20).enumerate(){
            let (l,r,fx)=x.at(i);
            let (t,b,fy)=y.at(i);
            for (j,row) in [t,b].into_iter().enumerate(){
                let mut temp=[0;8];
                let s=if bytes!=0 {
                    let k=j*bytes+(l-left)*bpp;
                    &self.rows[k..k+(r-l+1)*bpp]
                }else{
                    let span=&mut temp[..(r-l+1)*bpp];
                    read(bus,regs,base+row as u64*pitch+(l*bpp) as u64,span)?;
                    span
                };
                let k=j*8;
                if mask {
                    p[k..k+4].fill(s[0]);
                    p[k+4..k+8].fill(s[r-l]);
                }else{
                    p[k..k+4].copy_from_slice(&s[..4]);
                    p[k+4..k+8].copy_from_slice(&s[(r-l)*4..]);
                }
            }
            p[16..].copy_from_slice(&[fx,fy,0,0]);
        }
        self.process(if mask{MASK}else{SAMPLE},n,n);
        self.commit(bus);
        Some(0)
    }
