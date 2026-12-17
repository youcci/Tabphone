from src import *
hook(items)
src=Path('Vetro/crates')
p=src/'vetro-machine/src/blend.rs'
s=Path('render/mix.rs').read_text()
a=s.index('fn sample_local')
b=s.index('// Binary32',a)
s=s[:a]+'''fn sample_local(data:&mut [u8]) {
    // Match the two signed rounding multiplies of the ARM64 leaf.
    // 255*128 fits in a signed halfword. Neither stage saturates.
    for i in 0..data.len()/20 {
        let p=i*20;
        let x=i16x8_splat(i16::from(data[p+16])<<7);
        let y=i16x8_splat(i16::from(data[p+17])<<7);
        // SAFETY: the first 16 bytes of every 20-byte packet exist.
        // Each 4-byte result ends before the next packet.
        let pixels=unsafe { v128_load(data.as_ptr().add(p).cast()) };
        let mix=|a,b,w|i16x8_add(a,i16x8_q15mulr_sat(i16x8_sub(b,a),w));
        let v=mix(u16x8_extend_low_u8x16(pixels),u16x8_extend_high_u8x16(pixels),y);
        let r=i16x8_shuffle::<4,5,6,7,0,1,2,3>(v,v);
        let out=mix(v,r,x);
        let result=u32x4_extract_lane::<0>(u8x16_narrow_i16x8(out,out));
        data[4*i..4*i+4].copy_from_slice(&result.to_le_bytes());
    }
}

'''+s[b:]
s=s.replace('let cacheable=(64..=1024).contains(&n);','let cacheable=(64..=if matches!(op,SAMPLE|MASK){256}else{1024}).contains(&n);')
s=s.replace('const SAMPLE: usize=2;', '''const OVER:usize=0;
const EXPAND:usize=1;
const SAMPLE: usize=2;''')
s=s.replace('op==1','op==EXPAND').replace('op!=0','op!=OVER').replace('            0=>{let(f,b)', '            OVER=>{let(f,b)').replace('            1=>expand_half','            EXPAND=>expand_half').replace('VIMAGE_OVER=>0','VIMAGE_OVER=>OVER').replace('VIMAGE_EXPAND=>1','VIMAGE_EXPAND=>EXPAND')
s=s.replace('    let regs = translation_regs(cpu);', '''    let regs = translation_regs(cpu);
    // Unsupported alignment checks stay on the original guest path.
    if regs.sctlr & 2 != 0 {return;}''')
s=s.replace('        if n>=64 && self.min_gpu','        if n>=64 && self.min_gpu')
s=s.replace('            if n>=self.min_gpu[op] ||','            if n>=self.min_gpu[op] ||')
s=s.replace('self.cooldown[op]=micros.clamp(128,8192) as u32;', 'self.cooldown[op]=micros.clamp(256,8192) as u32;')
s=s.replace('        let n=cpu.x[1] as u32 as usize;', '''        // Verified call from the QuartzCore span dispatcher. These
        // leaves return void, consume w1 and advance the x2 pixel cursor.
        let n=cpu.x[1] as u32 as usize;''')
s=s.replace('        if op==PACK {\n            if n%2', '''        if op==PACK {
            // The guest uses a signed exponent-to-bias table and a
            // reciprocal scaling pair. Only substitute this exact case.
            if n%2''')
s=s.replace('            let mut table=[0;2048];','            let mut table=[0;2048];')
p.write_text(s)
# The CPU, JIT and panel must agree on every interpreter boundary.
p=src/'vetro-jit/src/sys.rs'
s=p.read_text()
a=s.index('matches!(a, PANEL_BEGIN')
b=s.index(')',a)+1
s=s[:a]+'display_boundary(a)'+s[b:]
a=s.index('/// CPU translation registers')
s=s[:a]+'''/// Entry points that must pass through the display bridge, even on a
/// cold straight-line run. All other code stays on its usual JIT path.
pub fn display_boundary(pc:u64)->bool{
    matches!(pc,PANEL_BEGIN|PANEL_CHANGED|VIMAGE_OVER|VIMAGE_EXPAND|VIMAGE_PACK|
             QC_RGB_ROW|QC_RGB_EDGE|QC_RGB_AFFINE|QC_MASK_ROW|QC_MASK_EDGE|QC_MASK_AFFINE)
}

'''+s[a:]
p.write_text(s)
p=src/'vetro-machine/src/machine/parallel.rs'
s=p.read_text()
a=s.index('            let bridge = matches!(')
b=s.index('            #[cfg(not(target_arch',a)
p.write_text(s[:a]+'''            let bridge = vetro_jit::sys::display_boundary(old_pc);
'''+s[b:])
p=src/'vetro-machine/src/panel.rs'
s=p.read_text()
a=s.index('    if matches!(pc, vetro_jit')
b=s.index('        return crate::blend',a)
p.write_text(s[:a]+'''    if !matches!(pc,PANEL_BEGIN|PANEL_CHANGED) && vetro_jit::sys::display_boundary(pc) {
'''+s[b:])
