from pathlib import Path
src=Path('Vetro/crates')
s=Path('rhythm/tint-sys.rs').read_text().replace('            | QC_RGB_ROW','            | 0x1845ba5c8\n            | QC_RGB_ROW')
(src/'vetro-jit/src/sys.rs').write_text(s)
s=Path('rhythm/tint-blend.rs').read_text().replace('    if entry == RB_MATRIX {','''    if entry == 0x1845ba5c8 {
        let mut m=PROFILE.lock().unwrap();
        *m.entry(cpu.x[30]).or_default()+=1;
        *m.entry((1<<48)|cpu.fpcr as u64).or_default()+=1;
        *m.entry((2<<48)|cpu.fpsr as u64).or_default()+=1;
        for i in [2,3,4,19,20,21,22,23,24,25,26,27,28] {
          if cpu.x[i]<=8192 {*m.entry(((i as u64+1)<<48)|cpu.x[i]).or_default()+=1;}
        }
        return;
    }
    if entry == RB_MATRIX {''')
p=Path('milestone/sample.py').read_text()
s+='\n'+p[p.index('static PROFILE:'):p.index('"""',p.index('static PROFILE:'))].replace('if *v>200000','if *v>=50')
(src/'vetro-machine/src/blend.rs').write_text(s)
