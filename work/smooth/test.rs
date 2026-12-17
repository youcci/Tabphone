#[path="../Vetro/crates/vetro-machine/src/half.rs"] mod half;
#[path="../Vetro/crates/vetro-machine/src/merge.rs"] mod merge;
fn main(){
 let table:Vec<_>=(0..merge::ENTRIES).map(merge::entry).collect();
 let mut err=0;
 let mut hash=0xcbf29ce484222325u64;
 for (i,p) in std::fs::read("smooth/expected").unwrap().chunks_exact(16).enumerate(){
    let f=|k:usize|u32::from_le_bytes(p[k*4..4*k+4].try_into().unwrap());
    let mut flags=0x800001b;
    let c=merge::pixel(&table,f(0),f(1),&mut flags);
    for v in [f(2),f(3)]{hash=(hash^v as u64).wrapping_mul(0x100000001b3);}
    if c!=f(2)||flags!=f(3){if err<12{println!("{i} {:08x} {:08x} want {:08x} {:08x} got {:08x} {:08x}",f(0),f(1),f(2),f(3),c,flags);}err+=1;}
 }
 println!("{} mismatches, hash {:016x}",err,hash);
}
