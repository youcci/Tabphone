from pathlib import Path
src=Path('capture/prev')
out=Path('Vetro/crates/vetro-machine/src')
s=(src/'blend.rs').read_text()
s+='\nuse std::sync::Mutex;'+(out/'blend.rs').read_text().split('use std::sync::Mutex;')[-1].split('static OBS:')[0]
s+="""
static OBS:Mutex<Vec<(u64,u32,u32,u32,u32)>>=Mutex::new(Vec::new());
pub fn audit(bus:&mut impl SysBus,regs:&TranslationRegs,base:u64,len:usize){
  let rows=std::mem::take(&mut *OBS.lock().unwrap());
  if rows.is_empty(){return}
  let mut pages=std::collections::BTreeSet::new();
  for v in (0..len).step_by(4096){
    if let Ok(p)=bus.translate(regs,base+v as u64,AccessReq{access:Access::Read,el:0,aligned:false}){pages.insert(p>>12);}
  }
  for (p,kind,lr,n,b) in rows{
   let inside=pages.contains(&(p>>12));
   probe(kind,lr as usize,inside as usize,0,n as usize,if b==1{1}else{0},if b==2{1}else{0});
  }
}
"""
s=s.replace('let qc = self.process(op, n, d.width);','''if op==OVER && d.height==1 && n>=12 {
let (fg,bg)=self.pair.split_at(n*4);
let mut prev=0;
for i in (0..n*4).step_by(32){
 let c=word(fg,i);
 let kind=match c {0xfff2f2f7=>1,0xff1c1c1e=>2,0xff636366=>3,0xff3a3a3c=>4,0xffd1d1d6=>5,0xdf000000|0xe0000000=>6,_=>continue};
 if kind==prev {continue}prev=kind;
 let back=word(bg,i);
 let b=if glass_key(back){1}else if (back&0xffffff)==0{2}else{0};
 let mut q=OBS.lock().unwrap();
 if q.len()<40000{q.push((self.writes[0].0,kind,cpu.x[30] as u32,n as u32,b));}
}
}
let qc = self.process(op, n, d.width);''')
(out/'blend.rs').write_text(s)
(out/'panel.rs').write_text((src/'panel.rs').read_text().replace('let mut packet = std::mem::take','crate::blend::audit(bus,regs,base,len);\n    let mut packet = std::mem::take'))
