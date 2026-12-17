
// The low byte selects the background luma, the high byte the source
// alpha. Each square and multiply truncates separately, as on ARM64.
pub const LUMA_ENTRIES:usize=256*256;
pub fn luma_weights(i:u32) -> u32 {
    let curve=|x:u32| (x*x+x)>>8;
    let coverage=curve(curve(i & 255))+1;
    let inverse=256-(((i >> 8)*coverage)>>8);
    coverage | (inverse << 16)
}

// Use four independent 16-bit lanes. Reassemble the two byte pairs
// before adding, preserving carries even for non-premultiplied inputs.
pub fn luma_pixel(background:u32, source:u32, table:&[u32]) -> (u32,u32,u64) {
    let y=(54*((background>>16)&255)+183*((background>>8)&255)+19*(background&255))>>8;
    let weights=table[(y|((source>>16)&0xff00)) as usize];
    let scale=|p:u32,k:u32|{
        const MASK:u64=0x00ff_00ff_00ff_00ff;
        let x=u64::from(p);
        let lanes=(x|(x<<24))&MASK;
        let q=(lanes*u64::from(k)>>8)&MASK;
        ((q|(q>>24)) as u32,q>>24)
    };
    let (fore,_)=scale(source,weights&65535);
    let (back,high)=scale(background,weights>>16);
    (fore.wrapping_add(back),fore,high)
}

#[test]
fn luma_blend_matches_each_integer_rounding_step() {
    let table:Vec<_>=(0..LUMA_ENTRIES as u32).map(luma_weights).collect();
    // Independent byte-wise reference including non-premultiplied inputs.
    let reference=|bg:u32,src:u32|{
        let [b,g,r,_]=bg.to_le_bytes().map(u32::from);
        let mut y=(19*b+183*g+54*r)/256;
        for _ in 0..2 { y=(y*y+y)/256; }
        let fg=src.to_le_bytes().map(|x|(u32::from(x)*(y+1)/256)as u8);
        let back=bg.to_le_bytes().map(|x|(u32::from(x)*(256-u32::from(fg[3]))/256)as u8);
        let fore=u32::from_le_bytes(fg);
        let last=u64::from(back[1])<<8|u64::from(back[3])<<24;
        (u32::from_le_bytes(back).wrapping_add(fore),fore,last)
    };
    for i in 0..65536u32 {
        let gray=0x01010101*(i&255);
        let rgb=i.wrapping_mul(0x9e3779b9);
        let src=(i<<16 & 0xff000000)|(rgb&0xffffff);
        for bg in [gray,rgb.rotate_left(11),!rgb] {
            assert_eq!(luma_pixel(bg,src,&table),reference(bg,src));
        }
    }
}
