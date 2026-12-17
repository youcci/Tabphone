use vetro_jit::translate::{Region,SysTarget,module};
use vetro_jit::wasm::MemoryImport;
fn main(){
 std::fs::write("../perf/runtime.wasm",vetro_jit::translate::runtime(MemoryImport{min:1,shared_max:Some(65536)})).unwrap();
 let s=SysTarget{el:0,tbi0:true,tbi1:false,spsel:false,fp:true,cntk:3,yields:false,parallel:true};
 let mut blocks=Vec::new();
 for size in 0..4 {
   for encoding in [0x08a07c00,0x08e0fc00,0x38200000,0x38e01000,0x38202000,0x38203000,0x38208000] {
     let w=encoding | size<<30 | 3<<16 | 2<<5 | 1;
     blocks.push(Region::linear(0x400000,vec![w,0xd65f03c0],Some(s)));
   }
 }
 std::fs::write("../perf/cases.wasm",module(&blocks,MemoryImport{min:1,shared_max:Some(65536)})).unwrap();
}
