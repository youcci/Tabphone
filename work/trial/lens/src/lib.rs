use metal2vulkan_air::{self as air,container::{parse,Library},budget::{Budget,Meter},SpecRequest};
use std::{fmt::Write,sync::Mutex};
static I:Mutex<Vec<u8>>=Mutex::new(Vec::new());
static O:Mutex<String>=Mutex::new(String::new());
#[unsafe(no_mangle)] pub extern "C" fn reserve(n:usize)->*mut u8{let mut b=I.lock().unwrap();b.resize(n,0);b.as_mut_ptr()}
#[unsafe(no_mangle)] pub extern "C" fn get()->*const u8{O.lock().unwrap().as_ptr()}
#[unsafe(no_mangle)] pub extern "C" fn probe()->usize{
 let b=I.lock().unwrap();let mut s=O.lock().unwrap();s.clear();scan(&b,&mut s);s.len()
}
fn scan(bytes:&[u8],s:&mut String){
 macro_rules! out{($($t:tt)*)=>{{let _=writeln!(s,$($t)*);}}}
 let Library::Metallib(lib)=parse(&bytes).unwrap() else { return; };
 let arg=lib.functions[0].name.to_string();
 for f in &lib.functions {
 if if arg.len()>0 {f.name!=arg} else {format!("{:?}",f.stage)!="Vertex"} {continue;}
 out!("stamp {} {} {}",f.name,f.bitcode.len(),f.bitcode.iter().fold(0xcbf29ce484222325u64,|h,x|(h^(*x as u64)).wrapping_mul(0x100000001b3)));let mut m=Meter::new(&Budget::with_deadline(None));

 let constants=std::collections::BTreeMap::new(); let e=air::decode(f.bitcode,&mut m).and_then(|d|air::specialize(d,&SpecRequest{entry:f.name.to_string(),constants,..Default::default()},&mut m));
 match e {
 Ok(e)=>{let fun=e.module.func(e.func).unwrap();let b=fun.body.as_ref().unwrap(); for (k,c) in e.module.consts().iter(){out!("CONST {k:?} {:?} {:?}",c.value,e.module.types().get(c.ty));} out!("GLOBAL {:?}",e.static_samplers);use air::ir::Idx;
 out!("{} {:?} nargs={} blocks={} inst={}", f.name,f.stage,fun.params.len(),b.blocks.len(),b.insts.len());
 if arg.is_empty(){out!("{} {:?}",f.name,e.ep.outputs.iter().map(|b|&b.name).collect::<Vec<_>>());} if !arg.is_empty(){for p in &e.ep.params{out!("ARG {} {:?} {:?} {:?}",p.param,p.name,p.ty.name,p.ty.size);out!("ROLE {:?}",p.role);} out!("OUT {:?}",e.ep.outputs);
 for s in &e.structs {for f in &s.members{out!("F {} {:?} {:?}",f.offset,f.name,f.type_name);}}

 out!("OUT {:?}",e.ep.outputs);
 for p in &e.ep.params{out!("B {} {:?}",p.param,p.role);}
 let mut unique=std::collections::BTreeSet::new();
 for i in 0..b.insts.len() {use air::ir::{Idx,InstId};let inst=b.insts.get(InstId::new(i as u32)).unwrap();
 if !matches!(&inst.kind,air::ir::InstKind::Br{..}){out!("INS {i} {:?} {:?}",e.module.types().get(inst.ty),inst.kind);}
 let txt=format!("{:?}",inst.kind);use air::ir::InstKind::*;
 let key=match &inst.kind {
 Call(c)=> {if txt.contains("Texture(") {let arg=c.args.iter().map(|a|match a{air::ir::Value::Const(id)=>format!("{:?}",e.module.consts().get(*id).unwrap().value),air::ir::Value::Arg(id)=>format!("{id:?}"),_=>"dyn".to_string()}).collect::<Vec<_>>();format!("sample {arg:?} {:?}",c.callee)}else{txt.split(" }, args:").next().unwrap().to_string()}},
 ICmp{pred,a,..}=>format!("ICmp {pred:?} {:?}",e.module.types().get(e.module.value_ty(e.func,*a).unwrap())),
FCmp{pred,a,..}=>format!("FCmp {pred:?} {:?}",e.module.types().get(e.module.value_ty(e.func,*a).unwrap())),
Cast{op,v}=>format!("Cast {op:?} {:?} {:?}",e.module.types().get(e.module.value_ty(e.func,*v).unwrap()),e.module.types().get(inst.ty)),
Gep{indices,base,..}=>format!("offset {base:?} {:?}",indices.iter().map(|a|match a{air::ir::Value::Const(id)=>format!("{:?}",e.module.consts().get(*id).unwrap().value),_=>"?".to_string()}).collect::<Vec<_>>()),
 Load{..}|Ret(_)|ExtractValue{..}=>format!("{} {:?}",txt.split([' ','(']).next().unwrap(),e.module.types().get(inst.ty)),
 _=>txt.split([',','(']).next().unwrap().to_string()
 };if unique.insert(key.clone()){out!("OP {}",key);}
 }
 }}
 Err(err)=>out!("{} ERROR {}",f.name,err),
 }
 }
}
