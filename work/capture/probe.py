from pathlib import Path
src=Path('capture/prev')
out=Path('Vetro/crates/vetro-machine/src')
s=(src/'blend.rs').read_text()
s+="""
use std::sync::Mutex;
static TRACE:Mutex<(Vec<[u32;9]>,Vec<[u32;9]>)>=Mutex::new((Vec::new(),Vec::new()));
pub fn probe(k:u32,w:usize,h:usize,pitch:u64,n:usize,a:u32,b:u32){
    let mut q=TRACE.lock().unwrap();
    let key=[k,w as u32,h as u32,pitch as u32];
    let row=if let Some(row)=q.0.iter_mut().rev().take(50).find(|r| r[..4]==key){row}else{
        if q.0.len()>=1024{return;} q.0.push([key[0],key[1],key[2],key[3],0,0,0,0,0]);q.0.last_mut().unwrap()
    };
    row[4]+=1;row[5]+=n as u32;row[6]+=a;row[7]+=b;
}
fn glass_key(c:u32)->bool{matches!(c,0xfff2f2f7|0xff1c1c1e|0xff636366|0xff3a3a3c|0xffd1d1d6)}
#[unsafe(no_mangle)]
pub extern "C" fn vetro_stats_plates()->u64{
 let mut q=TRACE.lock().unwrap();
 let (a,b)=&mut *q;
 std::mem::swap(a,b);a.clear();
 ((b.as_ptr() as u64)<<32)|b.len() as u64
}
"""
s=s.replace('let qc = self.process(op, n, d.width);','''if op==OVER{
let (fg,bg)=self.pair.split_at(n*4);
let mut a=0;let mut b=0;
for i in (0..n*4).step_by(32){ if glass_key(word(fg,i)){a+=1;if word(bg,i)>>24==255 {b+=1;}}}
probe(0,d.width,d.height,d.pitch,n,a,b);
}else{probe(op as u32,d.width,d.height,d.pitch,n,0,0);}
let qc = self.process(op, n, d.width);''')
s=s.replace('let mask = op == MASK;', '''probe(10+op as u32,((x.last>>16)+1)as usize,((y.last>>16)+1)as usize,pitch,n,0,0);
        let mask = op == MASK;''')
s=s.replace('load(cpu.x[1], &mut self.pair)?;', '''load(cpu.x[1], &mut self.pair)?;
        probe(if masked {22}else{21},0,0,0,n,if glass_key(word(&self.pair,0)){1}else{0},0);''',1)
(out/'blend.rs').write_text(s)
s=(src/'app/worker.mjs').read_text().replace('const geometry=motion.take(swaps);','''const value=swaps.vetro_stats_plates();
      if(Number(value&0xffffffffn))console.log('PROBE '+JSON.stringify(Array.from(new Uint32Array(swaps.memory.buffer,Number(value>>32n),Number(value&0xffffffffn)*9))));
      const geometry=motion.take(swaps);''')
Path('app/worker.mjs').write_text(s)
