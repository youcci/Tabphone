use metal2vulkan_air::{self as air,container::{parse,Library},budget::{Budget,Meter},SpecRequest};
fn main(){
 let bytes=std::io::read_to_string(std::io::empty()).unwrap(); drop(bytes);
 let mut bytes=vec![];std::io::Read::read_to_end(&mut std::io::stdin(),&mut bytes).unwrap();
 let Library::Metallib(lib)=parse(&bytes).unwrap() else {return;};
 println!("parsed {}",lib.functions.len());
 let arg=std::env::args().nth(1).unwrap_or_default();
 for f in &lib.functions {
 if if arg.len()>0 {f.name!=arg} else {format!("{:?}",f.stage)!="Vertex"} {continue;}
 let mut m=Meter::new(&Budget::with_deadline(None));
 let file=std::fs::read_to_string("liveboot/constants.txt").unwrap();
 let tag=if arg.contains("vert"){"META 64 "}else{"META 72 "};
 let ix=std::env::args().nth(2).unwrap().parse::<usize>().unwrap();
 let mut constants=std::collections::BTreeMap::new();
 for a in file.lines().filter_map(|s|s.split_once(tag).map(|p|p.1)).nth(ix).unwrap().split_whitespace(){
  let mut list=a.split(',').map(|s|s.parse::<u32>().unwrap()).collect::<Vec<_>>();
  for item in std::env::args().skip(3){let (id,x)=item.split_once('=').unwrap();if list[0]==id.parse::<u32>().unwrap(){list[2]=x.parse().unwrap();}}
  let ty=air::metal::DataType::try_from(list[1]).unwrap();
  let n=match list[1]{53|45|49=>1,41|37|16=>2,33|29|3|52|56=>4,50|54=>2,51|55=>3,_=>panic!("{ty:?}")};
  constants.insert(list[0],air::ConstValue{ty,bytes:list[2].to_le_bytes()[..n].into()});
 }
 let e=air::decode(f.bitcode,&mut m).and_then(|d|air::specialize(d,&SpecRequest{entry:f.name.to_string(),constants,..Default::default()},&mut m));
 match e {
 Ok(e)=>{println!("GLOBAL {:?}",e.static_samplers);let fun=e.module.func(e.func).unwrap();let b=fun.body.as_ref().unwrap();
 for (k,c) in e.module.consts().iter(){println!("CONST {k:?} {:?} {:?}",c.value,e.module.types().get(c.ty));}
 println!("{} {:?} nargs={} blocks={} inst={}", f.name,f.stage,fun.params.len(),b.blocks.len(),b.insts.len());
 if arg.is_empty(){println!("{} {:?}",f.name,e.ep.outputs.iter().map(|b|&b.name).collect::<Vec<_>>());} if !arg.is_empty(){for p in &e.ep.params{println!("ARG {} {:?} {:?} {:?}",p.param,p.name,p.ty.name,p.ty.size);println!("ROLE {:?}",p.role);} println!("OUT {:?}",e.ep.outputs);
 for s in &e.structs {for f in &s.members{println!("F {} {:?} {:?}",f.offset,f.name,f.type_name);}}

 println!("OUT {:?}",e.ep.outputs);
 for p in &e.ep.params{println!("B {} {:?}",p.param,p.role);}
 let mut unique=std::collections::BTreeSet::new();
 for i in 0..b.insts.len() {use air::ir::{Idx,InstId};let inst=b.insts.get(InstId::new(i as u32)).unwrap();
 if !matches!(&inst.kind,air::ir::InstKind::Br{..}){println!("INS {i} {:?} {:?}",e.module.types().get(inst.ty),inst.kind);}
 let txt=format!("{:?}",inst.kind);use air::ir::InstKind::*;
 let key=match &inst.kind {
 Call(c)=> {if txt.contains("Texture(") {let arg=c.args.iter().map(|a|match a{air::ir::Value::Const(id)=>format!("{:?}",e.module.consts().get(*id).unwrap().value),air::ir::Value::Arg(id)=>format!("{id:?}"),_=>"dyn".to_string()}).collect::<Vec<_>>();format!("sample {arg:?} {:?}",c.callee)}else{txt.split(" }, args:").next().unwrap().to_string()}},
 ICmp{pred,a,..}=>format!("ICmp {pred:?} {:?}",e.module.types().get(e.module.value_ty(e.func,*a).unwrap())),
FCmp{pred,a,..}=>format!("FCmp {pred:?} {:?}",e.module.types().get(e.module.value_ty(e.func,*a).unwrap())),
Cast{op,v}=>format!("Cast {op:?} {:?} {:?}",e.module.types().get(e.module.value_ty(e.func,*v).unwrap()),e.module.types().get(inst.ty)),
Gep{indices,base,..}=>format!("offset {base:?} {:?}",indices.iter().map(|a|match a{air::ir::Value::Const(id)=>format!("{:?}",e.module.consts().get(*id).unwrap().value),_=>"?".to_string()}).collect::<Vec<_>>()),
 Load{..}|Ret(_)|ExtractValue{..}=>format!("{} {:?}",txt.split([' ','(']).next().unwrap(),e.module.types().get(inst.ty)),
 _=>txt.split([',','(']).next().unwrap().to_string()
 };if unique.insert(key.clone()){println!("OP {}",key);}
 }
 }}
 Err(err)=>println!("{} ERROR {}",f.name,err),
 }
 }
}
