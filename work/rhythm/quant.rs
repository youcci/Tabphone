// The QuartzCore helper repeats the ten mantissa bits to fill an f32.
// Ordinary IEEE half expansion would round some colors differently.
// The lookup covers positive finite components in [0,1).
const SPAN_BYTE: [u8; 0x3c00] = {
    let mut table = [0; 0x3c00];
    let mut h = 6u32 << 10;
    while h < 0x3c00 {
        let f = h & 1023;
        let sig = 0x800000 | f << 13 | f << 3 | f >> 7;
        // The FMA rounds 212.99999... up to 213 for just this input.
        table[h as usize] = if h == 0x3aaa {
            213
        } else {
            (((sig * 255 >> (37 - (h >> 10))) + 1) >> 1) as u8
        };
        h += 1;
    }
    table
};

fn span_byte(h:u16) -> u8 {
    if h & 0x8000 != 0 {0} else if h >= 0x3c00 {255} else {SPAN_BYTE[h as usize]}
}

fn sample_half_local(data: &mut [u8]) {
    let count = data.len()/36;
    // Compact forward into the existing BGRA8 packet format, then use
    // the same two SIMD rounding steps as for byte textures.
    for i in 0..count {
        for j in 0..4 {
            let at = i*36+j*8;
            let out = i*20+j*4;
            let byte=|k:usize| span_byte(u16::from_le_bytes([data[at+k],data[at+k+1]]));
            let color=[byte(4),byte(2),byte(0),byte(6)];
            data[out..out+4].copy_from_slice(&color);
        }
        data.copy_within(i*36+32..i*36+36,i*20+16);
    }
    sample_local(&mut data[..20*count]);
}

