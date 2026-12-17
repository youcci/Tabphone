from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs').read_text()
s=src[src.index('struct Axis {'):src.index('impl Scratch {')]
s+="""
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
"""
Path('render/checkrows.rs').write_text(s)
