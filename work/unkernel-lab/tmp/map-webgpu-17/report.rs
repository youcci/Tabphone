use metal2vulkan_air::{self as air,container::{parse,Library},budget::{Budget,Meter},SpecRequest,abi::ParamRole as P};
fn main(){
 let bytes=std::fs::read("vector.metallib").unwrap();let Library::Metallib(lib)=parse(&bytes).unwrap() else {return;};
 for row in std::fs::read_to_string("variants").unwrap().lines(){
 let mut p=row.split_whitespace();let id=p.next().unwrap();let name=p.next().unwrap();let h=p.next().unwrap();
 let mut constants=std::collections::BTreeMap::new();
 for b in h.as_bytes().chunks_exact(80){
 let u:Vec<u8>=b.chunks_exact(2).map(|p|u8::from_str_radix(std::str::from_utf8(p).unwrap(),16).unwrap()).collect();
 let index=u32::from_le_bytes(u[..4].try_into().unwrap()); let ty=air::metal::DataType::try_from(u[4] as u32).unwrap();
 let n=if u[4]==53{1}else{4};constants.insert(index,air::ConstValue{ty,bytes:u[8..8+n].into()});
 }
 let Some(f)=lib.functions.iter().find(|f| f.name==name) else {println!("{id} {name} absent");continue};
 let mut m=Meter::new(&Budget::with_deadline(None));
 let e=air::decode(f.bitcode,&mut m).and_then(|d|air::specialize(d,&SpecRequest{entry:name.to_owned(),constants,..Default::default()},&mut m));
 match e {Ok(e)=>{let fun=e.module.func(e.func).unwrap();let b=fun.body.as_ref().unwrap();
 print!("{id} {} {} {} ",name.split("::").last().unwrap(),b.blocks.len(),b.insts.len());
 for p in &e.ep.params{let i=p.param; let info=match &p.role{P::VertexInput{location}=>format!("in{:?}",location.index),P::FragmentInput(_)=>"v".to_string(),P::Texture(t)=>format!("t{:?}",t.location.index),P::Sampler{location}=>format!("s{:?}",location.index),P::Buffer(b)=>format!("b{:?}/{}",b.location.index,p.ty.size.unwrap_or_default()),P::Builtin(_)=>"pos".to_string(),r=>format!("{:?}",r)};print!("{i}{} ",info.replace("Const(","").replace(")",""));}
 println!("-> {:?}",e.ep.outputs.iter().map(|o|o.field).collect::<Vec<_>>());
 std::fs::write(format!("info/{}-{}",id,name.split("::").last().unwrap()),format!("{:#?}\n{:#?}",e.ep,b.insts)).unwrap();
 }, Err(err)=>println!("{id} {name} {:?}",err)}
 }
}
