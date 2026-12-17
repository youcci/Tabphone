#[path="../Vetro/crates/vetro-analysis/src/introspect/kallsyms.rs"]
mod kallsyms;
fn main(){
 let image=std::fs::read("inputs/Image").unwrap();
 let Ok(s)=kallsyms::Symbols::from_image(&image) else {println!("No kernel symbol table");return};
 println!("{} kernel symbols",s.len());
 let base=s.get("_text").or_else(||s.get("_stext")).unwrap_or_default();
 for a in ["init_task","__arm64_sys_gettid","__arm64_sys_getpid","__get_task_comm"]{
 if let Some(p)=s.get(a){let i=(p-base)as usize; println!("{a} {i:x}"); if a=="init_task"{println!("offset {:?}",image[i..i+8192].windows(7).position(|w|w==b"swapper"))}else{for b in image[i..i+28].chunks(4){let word=u32::from_le_bytes(b.try_into().unwrap());print!("{word:08x}/{} ", (word>>10&4095)*4)}println!()}}
 }
}
