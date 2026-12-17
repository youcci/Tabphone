struct Axis {
    first: i64,
    step: i64,
    last: i64,
    clamp: bool,
}
impl Axis {
    fn new(pos: u32, step: u32, bound: u32, clamp: bool, n: usize) -> Option<Self> {
        if bound > 0x7ffe_ffff {
            return None;
        }
        let first = pos as i32 as i64 - 32768;
        let step = step as i32 as i64;
        let end = first + (n as i64 - 1) * step;
        let last = i64::from(bound);
        if first.min(end) < i32::MIN as i64 || first.max(end) + 65536 > i32::MAX as i64 {
            return None;
        }
        if !clamp && (first.min(end) < 0 || first.max(end) + 65536 > last) {
            return None;
        }
        Some(Self { first, step, last, clamp })
    }
    fn at(&self, i: usize) -> (usize, usize, u8) {
        let a = self.first + self.step * i as i64;
        let limit = |v: i64| if self.clamp { v.clamp(0, self.last) } else { v };
        let lo = limit(a);
        ((lo >> 16) as usize, (limit(a + 65536) >> 16) as usize, (lo >> 8) as u8)
    }
}

// Two adjacent source rows always have different parity. Keep only a
// short run of texels for each, local to this span and its validated image.
#[derive(Clone, Copy, Default)]
struct RowWindow {
    row: usize,
    left: usize,
    end: usize,
    data: [u8; 32],
}
impl RowWindow {
    fn texels(
        &mut self,
        row: usize,
        l: usize,
        r: usize,
        bpp: usize,
        bounds: (usize, usize),
        run: i64,
        fetch: impl FnOnce(usize, &mut [u8]) -> Option<()>,
    ) -> Option<&[u8]> {
        if row != self.row || l < self.left || r >= self.end {
            let (left, end) = if run < 0 {
                ((r + 1).saturating_sub((-run) as usize).max(bounds.0), r + 1)
            } else {
                (l, (l + run as usize).min(bounds.1))
            };
            fetch(left * bpp, &mut self.data[..(end - left) * bpp])?;
            self.row = row;
            self.left = left;
            self.end = end;
        }
        Some(&self.data[(l - self.left) * bpp..(r + 1 - self.left) * bpp])
    }
}


fn main() {
 let mut counts=[0usize,0];
 let mut cases=0;
 for bpp in [1,4] {
 for sx in [-3*65536,-65536,-35671,-2729,0,1,41117,65536,3*65536] {
 for sy in [-2*65536,-65536,-47771,-2501,-1,1,2577,58437,65536,3*65536] {
 for n in [1usize,2,7,64,256,1024,4096] {
 for clamp in [true,false] {
 let step=|ds:i32| if clamp { Axis::new(0x003abbcd,ds as u32,0x027affff,true,n) } else { Axis::new(0x3800bbcd,ds as u32,0x7ffeffff,false,n) };
 let (x,y)=(step(sx).unwrap(),step(sy).unwrap());
 let mut lines=[RowWindow::default();2];
 let (a,b)=(x.at(0),x.at(n-1));
 let left=a.0.min(b.0);
 let end=a.1.max(b.1)+1;
 let mut run=(2+2*x.step.abs()/y.step.abs()).min(8);
 if x.step<0{run= -run;}
 for i in 0..n {
   let (l,r,_)=x.at(i);
   let (t,b,_)=y.at(i);
   for row in [t,b] {
     let load=|addr:usize| ((row*90379+addr*16901+addr/37)%251) as u8;
     let texels=lines[row&1].texels(row,l,r,bpp,(left,end),run,|offset,buf|{
       assert!(offset>=left*bpp&&offset+buf.len()<=end*bpp);
       counts[0]+=1;
       for (k,v) in buf.iter_mut().enumerate(){*v=load(k+offset);}
       Some(())
     }).unwrap();
     assert_eq!(texels.len(),(r+1-l)*bpp);
     for (i,&v) in texels.iter().enumerate(){assert_eq!(v,load(l*bpp+i));}
     counts[1]+=1;
   }
 }
 cases+=1;
 }
 }
 }
 }
 }
 println!("{cases} spans, {} fetches vs {} uncached, exact bytes.",counts[0],counts[1]);
}
