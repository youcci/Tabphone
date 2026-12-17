from pathlib import Path
src=Path('engine/base/helper.rs').read_text()
a=src.index('fn half_vector(')
b=src.index('/// `env.simd',a)
s=src[a:b]
s=s.replace('''        Multiply,
        Step''','''        Multiply,
        Add(bool),
        Accumulate(bool),
        Step''')
s=s.replace('    let (rd, rn, rm, q, broadcast, op) = match i {','''    let reg = |r: u8| off::V as usize + 16 * r as usize;
    let mut result = [0u8; 16];
    let mut flags = 0;
    let (rd, rn, rm, lanes, broadcast, op) = match i {''')
s=s.replace('                (true, false, 0b11011) => Op::Multiply,','''                (true, false, 0b11011) => Op::Multiply,
                (false, _, 0b11010) => Op::Add(a),
                (false, _, 0b11001) => Op::Accumulate(a),''')
s=s.replace('(rd, rn, rm, q, None, op)', '(rd, rn, rm, if q { 8 } else { 4 }, None, op)')
a1=s.index('        FpInsn::VIndexed')
b1=s.index('        let x = word',a1)
s=s[:a1]+'''        FpInsn::VIndexed { half: true, scalar: false, u: false, opcode, index, rd, rn, rm, q, .. } => {
            let op = match opcode {
                1 | 5 => Op::Accumulate(opcode == 5),
                9 => Op::Multiply,
                _ => return false,
            };
            (rd, rn, rm, if q { 8 } else { 4 }, Some(index as usize), op)
        }
        FpInsn::VPairScalar {half:true,a:false,opcode:13,rn,rd,..} =>
            (rd,rn,rn,1,Some(1),Op::Add(false)),
        FpInsn::Dp2 {ty:3,opcode,rm,rn,rd} => {
            let op = match opcode {
                0 => Op::Multiply,
                2 | 3 => Op::Add(opcode==3),
                _ => return false,
            };
            (rd,rn,rm,1,None,op)
        }
        _ => return convert_half(st,i),
    };
    let word = |i: usize| u16::from_le_bytes([st[i], st[i + 1]]);
    for j in 0..lanes {
''' +s[b1:]
s=s.replace('            Op::Step(sqrt) => {','''            // The sum or difference of two halves is exact in f64.
            Op::Add(subtract) => {
                let b=expand16(y);
                narrow16(expand16(x)+if subtract {-b} else {b},&mut flags)
            }
            Op::Accumulate(subtract) => {
                let acc=word(reg(rd)+2*j);
                if acc & 0x7c00 == 0x7c00 {return false;}
                let p=expand16(x)*expand16(y);
                let p=if subtract {-p} else {p};
                let a=expand16(acc);
                let sum=a+p;
                // FastTwoSum. Subtraction of the larger term is exact.
                // A lost low bit can change a halfway result or FPSR.
                if (if a.abs()>=p.abs(){sum-a!=p}else{sum-p!=a}) {return false;}
                narrow16(sum,&mut flags)
            }
            Op::Step(sqrt) => {''').replace('if (if a.abs()>=p.abs(){sum-a!=p}else{sum-p!=a}) {return false;}','let exact=if a.abs()>=p.abs(){sum-a==p}else{sum-p==a};\n                if !exact {return false;}')
s=s.replace('    st[reg(rd)..reg(rd) + 16].copy_from_slice(&result);','''    commit_half(st,reg(rd),result,flags)
}

// FCVT, FCVTL[2] and FCVTN[2]. Stage the output in case the source and
// destination alias. The upper narrowing form preserves the low half.
fn convert_half(st:&mut [u8],i:FpInsn)->bool{
    let (rd,rn,narrow,high,n)=match i{
        FpInsn::Dp1{ty:0,opcode:7,rn,rd}=>(rd,rn,true,false,1),
        FpInsn::Dp1{ty:3,opcode:4,rn,rd}=>(rd,rn,false,false,1),
        FpInsn::VTwoMisc{u:false,sz:false,scalar:false,opcode:op @ (22|23),rn,rd,q,..}=>
            (rd,rn,op==22,q,4),
        _=>return false,
    };
    let dest=off::V as usize + 16*rd as usize;
    let src=off::V as usize + 16*rn as usize;
    let mut flags=0;
    let mut result=[0;16];
    let offset=if high {8} else {0};
    if narrow && high { result[..8].copy_from_slice(&st[dest..dest+8]); }
    for j in 0..n {
        let half=2*j+offset;
        let single=4*j;
        if narrow {
            let pos=src+single;
            let value=f32::from_le_bytes(st[pos..pos+4].try_into().unwrap());
            if !value.is_finite() { return false; }
            let h=narrow16(f64::from(value),&mut flags);
            result[half..half+2].copy_from_slice(&h.to_le_bytes());
        } else {
            let pos=src+half;
            let h=u16::from_le_bytes(st[pos..pos+2].try_into().unwrap());
            if h & 0x7c00 == 0x7c00 {return false;}
            let value=expand16(h) as f32;
            result[single..single+4].copy_from_slice(&value.to_le_bytes());
        }
    }
    commit_half(st,dest,result,flags)
}

fn commit_half(st:&mut [u8],dest:usize,result:[u8;16],flags:u32)->bool{
    st[dest..dest+16].copy_from_slice(&result);''')
src=src[:a]+s+src[b:]
src=src.replace('for n in 0..64 {','for n in 0..1024 {').replace('0x0ecf0400] {','''0x0ecf0400,
                0x0e461484,0x0ec614e7,0x0f0810e6,0x0f1850e6,0x0e2168e7,0x0e2178a5,0x0e480ce0,
                0x5e30d8e7,0x1ee52800,0x1e23c0a5,0x1ee240a5] {''').replace('for w in [word, word | (1 << 30)] {','''for w in [word, if word & 0x10000000 == 0 {word|(1<<30)}else{word}] {''')
Path('Vetro/crates/vetro-jit/src/helper.rs').write_text(src)
