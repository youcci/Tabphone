#[path="../Vetro/crates/vetro-analysis/src/introspect/kallsyms.rs"]
mod kallsyms;
fn main(){
 let image=std::fs::read("inputs/Image").unwrap();
 let Ok(s)=kallsyms::Symbols::from_image(&image) else {println!("No kernel symbol table");return};
 println!("{} kernel symbols",s.len());
 let base=s.get("_text").or_else(||s.get("_stext")).unwrap_or_default();
 for a in std::env::args().skip(1) {
 let off=u64::from_str_radix(&a,16).unwrap();
 if let Some((sym,delta))=s.lookup(base+off){println!("{a} {} + {delta}",sym.name)}
 }
}
