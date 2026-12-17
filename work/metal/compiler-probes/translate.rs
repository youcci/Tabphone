fn main(){
 let mut bytes=vec![];std::io::Read::read_to_end(&mut std::io::stdin(),&mut bytes).unwrap();
 for i in 0..4{println!("{:?}",tabphone_metal::translate(&bytes,i).map(|s|s.len()));}
}
