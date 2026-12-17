#[path="../Vetro/crates/vetro-analysis/src/introspect/btf.rs"]
mod btf;
fn main(){
 let image=std::fs::read("inputs/Image").unwrap();
 if let Some((_,b))=btf::Btf::find_in(&image){for field in ["pid","tgid","comm","group_leader"]{println!("{field} {:?}",b.offset_of("task_struct",field))}}else{println!("no btf")}
}
