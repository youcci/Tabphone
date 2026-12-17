from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs').read_text()
dst=Path('graphics/math')
dst.mkdir(exist_ok=True)
(dst/'Cargo.toml').write_text('''[package]
name = "verify_pixels"
version = "0.0.1"
edition = "2024"
[lib]
crate-type = ["cdylib"]
path = "math.rs"
[profile.release]
panic = "abort"
''')
(dst/'math.rs').write_text('''#![no_std]
use core::arch::wasm32::*;
#[panic_handler]
fn panic(_: &core::panic::PanicInfo)->!{unreachable()}
'''+src[src.index('fn simd('):src.index('impl Scratch {')]+'''
#[unsafe(no_mangle)]
pub unsafe extern "C" fn verify(ptr:*mut u8,n:usize,w:usize)->u32 {
    let a=unsafe{core::slice::from_raw_parts_mut(ptr,n*8)};
    if w==0{expand_half(a,n);return 0;}
    let(f,b)=a.split_at_mut(n*4);
    simd(f,b,w) as u32
}
''')
