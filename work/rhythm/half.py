from pathlib import Path
src=Path('Vetro/crates')
s=Path('rhythm/tint-sys.rs').read_text().replace('pub const QC_TINT:', 'pub const QC_HALF_ROW: u64 = 0x1845a32c4;\npub const QC_TINT:').replace('            | QC_TINT','            | QC_HALF_ROW\n            | QC_TINT')
(src/'vetro-jit/src/sys.rs').write_text(s)
s=Path('rhythm/tint-blend.rs').read_text().replace('QC_MASK_AFFINE, QC_MASK_EDGE,','QC_HALF_ROW, QC_MASK_AFFINE, QC_MASK_EDGE,',1).replace('verified: [Vec<u8>; 12]','verified: [Vec<u8>; 15]').replace('            QC_TINT =>','''            0x1845a3258 => (12,0x1e0,0x1ab47b7abf22f95c),
            0x1845ba5c8 => (13,0xf4,0x9bf0870f4b223e0a),
            0x1845655cc => (14,0x50,0xb27ca467f40ab9eb),
            QC_TINT =>''')
s=s.replace('    if entry == QC_TINT {','''    if entry == QC_HALF_ROW {
        SCRATCH.with(|s| s.borrow_mut().half_row(cpu,bus,&regs));
        return;
    }
    if entry == QC_TINT {''')
s=s.replace('const MASK: usize = 4;', 'const MASK: usize = 4;\nconst SAMPLE_HALF: usize = 7;').replace('[usize; 5]','[usize; 8]').replace('[u32; 5]','[u32; 8]').replace('resize_with(5 * 256','resize_with(8 * 256').replace('matches!(op, SAMPLE | MASK)','matches!(op, SAMPLE | MASK | SAMPLE_HALF)').replace('4 for expand and 20 for sampling.','4 for expand, 20 for byte spans and 36 for half spans.').replace('            SAMPLE | MASK =>','            SAMPLE_HALF => sample_half_local(&mut self.pair),\n            SAMPLE | MASK =>')
s=s.replace('fn sample_local(',Path('rhythm/quant.rs').read_text()+'fn sample_local(').replace('data: [u8; 32],','data: [u8; 64],').replace('#[derive(Clone, Copy, Default)]\nstruct RowWindow','#[derive(Clone, Copy)]\nstruct RowWindow').replace('impl RowWindow {','''impl Default for RowWindow {
    fn default() -> Self {
        Self {row:0,left:0,end:0,data:[0;64]}
    }
}
impl RowWindow {''')
i=s.index('        let src_len = (y.last')
j=s.index('    // The verified caller allocates',i)
t=s[i:j].replace('        let dst = cpu.x[2];\n','').replace('self.pair.resize(n * 20','self.pair.resize(n * packet').replace('chunks_exact_mut(20)','chunks_exact_mut(packet)').replace('                let k = j * 8;\n                if mask {','''                let k = j * 8;
                if half {
                    let right=(r-l)*8;
                    let a=wide(s,0);
                    let b=wide(s,right);
                    // Preserve NaN and infinity handling in the guest.
                    for z in [a,b] {
                        for shift in [0,16,32,48] {
                            if (z>>shift)&0x7c00==0x7c00{return None;}
                        }
                    }
                    p[2*k..2*k+8].copy_from_slice(&a.to_le_bytes());
                    p[2*k+8..2*k+16].copy_from_slice(&b.to_le_bytes());
                } else if mask {''').replace('p[16..].copy_from_slice','p[packet-4..].copy_from_slice').replace('self.process(if mask { MASK } else { SAMPLE }, n, n);','self.process(op,n,n);').replace('Some(0)','Some(())')
s=s[:i].replace('        let bpp = if mask { 1 } else { 4 };\n','')+'''        self.span(bus,regs,(base,pitch),[x,y],cpu.x[2],n,if mask{MASK}else{SAMPLE})?;
        Some(0)
    }

'''+Path('rhythm/span.rs').read_text()+t+s[j:]
(src/'vetro-machine/src/blend.rs').write_text(s)
