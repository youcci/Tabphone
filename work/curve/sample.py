from pathlib import Path
src=Path('Vetro/crates')
s=Path('curve/old-sys.rs').read_text().replace('            | QC_RGB_ROW','            | 0x184598ef4\n            | QC_RGB_ROW')
(src/'vetro-jit/src/sys.rs').write_text(s)
s=Path('curve/old-blend.rs').read_text().replace('    if entry == RB_MATRIX {','''    if entry == 0x184598ef4 {
        let n=cpu.x[1] as u32 as u64;
        let mut frame=[0u8;104];
        if read(bus,&regs,cpu.sp,&mut frame).is_none(){return}
        let mut bytes=Vec::new();
        for r in [1,2,4,9,10,11,12,13,14,15,17,21,23,25,26,27,28,29,30,31]{
            bytes.extend_from_slice(&(cpu.v[r] as u64).to_le_bytes());
        }
        bytes.extend_from_slice(&frame[4..56]);
        bytes.extend_from_slice(&frame[60..80]);
        bytes.extend_from_slice(&frame[84..104]);
        let base=fingerprint(&bytes);
        bytes.extend_from_slice(&(cpu.v[3] as u64).to_le_bytes());
        bytes.extend_from_slice(&(n as u32).to_le_bytes());
        let hash=fingerprint(&bytes);
        let mut m=PROFILE.lock().unwrap();
        let mask=(1u64<<48)-1;
        *m.entry(n&mask).or_default()+=1;
        for (i,key) in [cpu.fpcr as u64,cpu.fpsr as u64,base,hash,cpu.v[23] as u32 as u64,frame[96..100].try_into().map(u32::from_le_bytes).unwrap() as u64,frame[100..104].try_into().map(u32::from_le_bytes).unwrap() as u64].into_iter().enumerate(){
          *m.entry(((i as u64+1)<<48)|(key&mask)).or_default()+=n;
        }
        return;
    }
    if entry == RB_MATRIX {''')
p=Path('milestone/sample.py').read_text()
s+='\n'+p[p.index('static PROFILE:'):p.index('"""',p.index('static PROFILE:'))].replace('if *v>200000','if *v>=1')
(src/'vetro-machine/src/blend.rs').write_text(s)
s=Path('stretch/qa.mjs').read_text().replace("    if(msg.text().startsWith('Input handoff'))","    if(msg.text().startsWith('TRACE '))console.log(msg.text());\n    if(msg.text().startsWith('Input handoff'))")
Path('curve/sample.mjs').write_text(s)
