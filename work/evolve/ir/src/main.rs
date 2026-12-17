use metal2vulkan_air::container::{parse,Library};
use metal2vulkan::{device::{Device,DeviceDescription},pipeline::{EntryDescriptor,EntryRef,LoweringInputs},Budget};
fn main(){
 let dev=Device::from_queries(DeviceDescription::from_khronos_json(&std::fs::read_to_string(std::env::args().nth(1).unwrap()).unwrap(),None).unwrap()).unwrap();
 let p=dev.profile();let mut b=vec![];std::io::Read::read_to_end(&mut std::io::stdin(),&mut b).unwrap();
 let Library::Metallib(lib)=parse(&b).unwrap() else {return;};
 for f in &lib.functions {
 let e=EntryDescriptor::new(f.bitcode,EntryRef::Name(&f.name));
 let (c,_)=p.compile_entry(&e,&LoweringInputs::new(),&Budget::with_deadline(None));
 let s=match c.and_then(|c|p.link_standalone(&c)){Ok(s)=>s,Err(err)=>{println!("{} SPV {:?}",f.name,err);continue}};
 let module =match naga::front::spv::Frontend::new(s.words.iter().copied(),&Default::default()).parse(){Ok(m)=>m,Err(err)=>{println!("{} naga {:?}",f.name,err);continue}};
 let info=match naga::valid::Validator::new(naga::valid::ValidationFlags::all(),naga::valid::Capabilities::all()).validate(&module){Ok(i)=>i,Err(err)=>{println!("{} validation {:?}",f.name,err);continue}};
 println!("{} result {:?}",f.name,naga::back::wgsl::write_string(&module,&info,naga::back::wgsl::WriterFlags::empty()).map(|r|r.len()));
 }}
