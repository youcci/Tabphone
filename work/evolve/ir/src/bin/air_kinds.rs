use metal2vulkan_air::{self as air,container::{parse,Library},budget::{Budget,Meter},ir::{Idx,FuncId,InstKind::*}};
fn main(){
 let mut bytes=vec![];std::io::Read::read_to_end(&mut std::io::stdin(),&mut bytes).unwrap();
 let Library::Metallib(lib)=parse(&bytes).unwrap() else {return;};
 for f in &lib.functions {
 if f.name!="fixed_frag_lph_cph" {continue;}
 let mut m=Meter::new(&Budget::with_deadline(None));
 let e=air::decode(f.bitcode,&mut m).unwrap();
 for i in 0..999{
 let id=FuncId::new(i);
 let Some(fun)=e.module.func(id) else {break;};
 let Some(b)=fun.body.as_ref() else {continue;};
 for (_,ins) in b.insts.iter(){
 let txt=format!("{:?}",ins.kind);let key=match &ins.kind {
 ICmp{pred,a,..}=>format!("ICmp {pred:?} {:?}",e.module.types().get(e.module.value_ty(id,*a).unwrap())),
 Cast{op,v}=>format!("Cast {op:?} {:?} {:?}",e.module.types().get(e.module.value_ty(id,*v).unwrap()),e.module.types().get(ins.ty)),
 ExtractValue{indices,..}=>format!("ExtractValue {indices:?}"),
 _=>txt.split([' ','(']).next().unwrap().to_string()
 };println!("{key}");
 }
 }
 }
}
