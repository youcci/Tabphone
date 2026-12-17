from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs').read_text()
dst=Path('graphics/math/math.rs')
s=Path('render/oldmath').read_text()
s=s[:s.index('fn simd(')]+src[src.index('fn simd('):src.index('// Fixed-point span')]+src[src.index('fn word('):src.index('struct Axis')]+s[s.index('#[unsafe(no_mangle)]'):]
s+='''
#[unsafe(no_mangle)]
pub unsafe extern "C" fn resample(ptr:*mut u8,n:usize) {
    sample_local(unsafe{core::slice::from_raw_parts_mut(ptr,n*20)});
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pack(ptr:*mut u8,n:usize)->u32 {
    let a=unsafe{core::slice::from_raw_parts_mut(ptr,n*4)};
    let Some(inexact)=validate_f32(a) else{return 2;};
    pack_local(a);
    inexact as u32
}
'''
dst.write_text(s)
