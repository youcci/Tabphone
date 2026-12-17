from pathlib import Path
src=Path('Vetro/crates')
s=Path('rhythm/from-sys.rs').read_text().replace('            | QC_RGB_ROW','            | 0x1845b3760\n            | QC_RGB_ROW')
(src/'vetro-jit/src/sys.rs').write_text(s)
s=Path('rhythm/from-blend.rs').read_text().replace('    if entry == RB_MATRIX {','''    if entry == 0x1845b3760 {
        let n=cpu.x[2];
        let mut m=PROFILE.lock().unwrap();
        *m.entry(n).or_default()+=1;
        *m.entry((1<<48)|cpu.fpcr as u64).or_default()+=1;
        *m.entry((2<<48)|cpu.fpsr as u64).or_default()+=1;
        *m.entry((3<<48)|(cpu.x[1]==cpu.x[0]) as u64).or_default()+=1;
        *m.entry((4<<48)|cpu.x[30]).or_default()+=1;
        let mut matrix=[0;80];
        if read(bus,&regs,cpu.x[3],&mut matrix).is_some(){
          let id=fingerprint(&matrix)&0xffff;
          *m.entry((5<<48)|id).or_default()+=1;
          for (j,b) in matrix.chunks_exact(4).enumerate(){
            let val=u32::from_le_bytes(b.try_into().unwrap());
            m.insert((6<<48)|(id<<8)|(j as u64),val as u64);
          }
        }
        return;
    }
    if entry == RB_MATRIX {''')
p=Path('milestone/sample.py').read_text()
s+='\n'+p[p.index('static PROFILE:'):p.index('"""',p.index('static PROFILE:'))].replace('if *v>200000','')
(src/'vetro-machine/src/blend.rs').write_text(s)
