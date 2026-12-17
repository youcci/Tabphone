#[path="../Vetro/crates/vetro-machine/src/half.rs"] mod half;
#[path="../Vetro/crates/vetro-machine/src/merge.rs"] mod merge;
#[unsafe(no_mangle)]
pub extern "C" fn verify()->u32 {
 let table:Vec<_>=(0..merge::ENTRIES).map(merge::entry).collect();
 let mut count=0;
 for p in include_bytes!("expected").chunks_exact(16){
    let f=|k:usize|u32::from_le_bytes(p[k*4..4*k+4].try_into().unwrap());
    let mut flags=0x800001b;
    let c=merge::pixel(&table,f(0),f(1),&mut flags);
    assert_eq!(c,f(2));
    assert_eq!(flags,f(3));
    count+=1;
 }
 count
}
static TABLE:std::sync::OnceLock<Vec<merge::Entry>>=std::sync::OnceLock::new();
#[unsafe(no_mangle)]
pub extern "C" fn allocate()->*mut u32{
 TABLE.get_or_init(|| (0..merge::ENTRIES).map(merge::entry).collect());
 Box::leak(vec![0u32;65536].into_boxed_slice()).as_mut_ptr()
}
#[unsafe(no_mangle)]
pub extern "C" fn grid(ptr:*mut u32)->u32{
 let table=TABLE.get().unwrap();
 let mut flags=0x800001b;
 for (i,p) in include_bytes!("program")[8192+262144..8192+524288].chunks_exact(4).enumerate(){
    let a=u32::from_le_bytes(p.try_into().unwrap());
    let off=8192+524288+i*4;
    let b=u32::from_le_bytes(include_bytes!("program")[off..off+4].try_into().unwrap());
    unsafe{*ptr.add(i)=merge::pixel(&table,a,b,&mut flags);}
 }
 flags
}
