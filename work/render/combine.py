from src import *
hook(items)
p=src/'vetro-machine/src/blend.rs'
s=Path('render/blend.rs').read_text()
s='''//! Browser translation of verified QuartzCore and vImage leaf operations.
//! No changes are made to guest code, signed images or page tables.
'''+s[s.index('use crate::'):]
s=s.replace('VIMAGE_OVER, translation_regs','VIMAGE_OVER, translation_regs,'+','.join(items)).replace('pixels: usize, expand: u32','pixels: usize, op: u32')
s=s.replace('    min_gpu: [usize; 2],\n    since_probe: [u32; 2],','''    min_gpu: [usize; 5],
    since_probe: [u32; 5],
    cooldown: [u32; 5],
    rows:Vec<u8>,
    tiles:Vec<Tile>,''')
a=s.index('    let (len, hash)')
b=s.index('// Cache the physical spans',a)
s=s[:a]+'''    let (len,hash) = match entry {
        VIMAGE_OVER => (0x25c, 0xc90e7f93d1920673u64),
        VIMAGE_EXPAND => (0xd4, 0xd3edcc8c92de8981u64),
'''+''.join(l.split('),')[0]+'),\n' for l in Path('render/const').read_text().splitlines())+'''        _=>return false,
    };
    let mut code = [0; 0x25c];
    read(bus,regs,entry,&mut code[..len]).is_some() && fingerprint(&code[..len])==hash
}
fn fingerprint(code:&[u8])->u64{
    code.chunks_exact(4).fold(0xcbf29ce484222325u64,|h,w|(h^word(w,0) as u64).wrapping_mul(0x100000001b3))
}

'''+s[b:]
s=s.replace('    writes: &mut Vec<(u64, usize)>,','    writes: &mut Vec<(u64, usize)>,\n    bpp:usize,').replace('let packed = img.pitch == img.width as u64 * 4;', 'let packed = img.pitch == (img.width*bpp) as u64;').replace('img.width * img.height * 4','img.width * img.height * bpp').replace('img.height, img.width * 4','img.height, img.width * bpp')
s=s.replace('fn overlaps(&self, dst: &Self)', 'fn overlaps(&self, dst: &Self,src_bpp:usize,dst_bpp:usize)').replace('let end = |img: &Self| img.base + img.pitch * (dst.height as u64 - 1) + dst.width as u64 * 4;\n        self.base < end(dst) && dst.base < end(self)','let end = |img: &Self,bpp:usize| img.base + img.pitch * (dst.height as u64 - 1) + (dst.width*bpp) as u64;\n        self.base < end(dst,dst_bpp) && dst.base < end(self,src_bpp)')
s=s.replace('impl Scratch {',Path('render/samples.rs').read_text()+'\n')
a=s.index('    ) -> Option<bool> {\n        let expand')
b=s.index('        let n = d.width',a)
s=s[:a]+'''    )->Option<u32>{
        let op=match entry{
            VIMAGE_OVER=>0,
            VIMAGE_EXPAND=>1,
            VIMAGE_PACK=>PACK,
            _=>return self.resample(cpu,bus,regs,entry),
        };
        let unary=op!=0;
        let dst_bpp=if op==PACK{2}else{4};
        let d=Image::descriptor(bus,regs,cpu.x[if unary{1}else{2}],dst_bpp as u64)?;
'''+s[b:]
s=s.replace('|| (expand && d.width','|| (unary && d.width')
s=s.replace('destination(bus, regs, &d, &mut self.writes)?;', '''if op==PACK {
            if n%2!=0 || cpu.fpcr!=0 || cpu.v[0] as u32!=0x77800000 || cpu.v[1] as u32!=0x07800000 {return None;}
            let mut table=[0;2048];
            read(bus,regs,0x247d1c4f0,&mut table)?;
            if fingerprint(&table)!=0xeb7f3bf6d4054b25{return None;}
        }
        destination(bus, regs, &d, &mut self.writes,dst_bpp)?;''')
s=s.replace('let bpp = if expand','let bpp = if op==1').replace('if expand { n * 4','if unary { n * 4').replace('if expand { 1 }','if unary { 1 }').replace('src.overlaps(&d)','src.overlaps(&d,bpp,dst_bpp)').replace('(expand && src.base','(unary && src.base').replace('if expand && self.pair','if op==1 && self.pair')
a=s.index('        let mut gpu = false;')
b=s.index('        let mut offset = 0;',a)
s=s[:a]+'''        let inexact=op==PACK && validate_f32(&self.pair)?;
        let qc=self.process(op,n,d.width);
        self.commit(bus);
        Some((u32::from(qc)<<27)|(u32::from(inexact)<<4))
    }
    fn commit(&self,bus:&mut MmuBus<impl SysPhys>){
'''+s[b:]
s=s.replace('        Some(qc)\n','')
s=s.replace('if let Some(qc) =','if let Some(status) =')
s=s[:s.index('        if qc {')]+'''        cpu.fpsr |= status;
        if matches!(entry,VIMAGE_OVER|VIMAGE_EXPAND|VIMAGE_PACK){
            cpu.x[0]=0;
        }else{
            cpu.x[2]+=4*(cpu.x[1] as u32 as u64);
            cpu.x[1]=0;
            if entry==QC_MASK_ROW{cpu.set_flags(false,true,true,false);}
        }
        cpu.pc=cpu.x[30];
    }
}
'''
p.write_text(s)
p=Path('app/worker.mjs')
s=Path('render/prior/worker.mjs').read_text().replace("log+='[vImage] '+(b>>32n)+", "const cache=swaps.vetro_tile_reuse();\n      log+='[render] '+(b>>32n)+").replace("+(b&0xffffffffn)+' Wasm\\n';","+(b&0xffffffffn)+' Wasm, '+(cache>>32n)+' cached draws ('+(cache&0xffffffffn)+' pixels)\\n';")
p.write_text(s)
