// QuartzCore's mask gradients use FP16 multiply and reciprocal refinement
// on short vectors. A finite half is a multiple of 2^-24, so its product
// is a multiple of 2^-48, with <=22 significant bits. Adding 2 or 3 to
// that product also fits exactly in f64 (at most 51 significant bits).
// Round once from that exact value, including subnormal and FPSR cases.
fn expand16(h:u16)->f64{
    let mag=h & 0x7fff;
    let value=if mag < 1024 {
        f64::from(mag)*(1.0/16777216.0)
    }else{
        f64::from_bits((u64::from(mag)<<42)+(1008u64<<52))
    };
    if h>>15!=0 {-value} else {value}
}

fn narrow16(v:f64,flags:&mut u32)->u16{
    use vetro_cpu::simd::fp::{IXC,OFC,UFC};
    let bits=v.to_bits();
    let sign=((bits>>48)&32768) as u16;
    if v==0.0 {return sign;}
    let exp=((bits>>52)&2047) as i32-1023;
    if exp < -25 {
        *flags |= IXC|UFC;
        return sign;
    }
    let distance=42.max(28-exp);
    let value=(bits&((1u64<<52)-1))|(1u64<<52);
    let rem=value&((1u64<<distance)-1);
    let midpoint=1u64<<(distance-1);
    let mut mantissa=value>>distance;
    if rem!=0{
        *flags |= IXC;
        if exp< -14 {*flags|=UFC;}
        if rem>midpoint || rem==midpoint && mantissa&1==1 {mantissa+=1;}
    }
    let magnitude=(((exp+14).max(0) as u32)<<10)+mantissa as u32;
    if magnitude>=0x7c00 {
        *flags|=IXC|OFC;
        return sign|0x7c00;
    }
    sign|magnitude as u16
}

// Read only the input lanes, staging the whole result before writing
// anything. An unsupported mode or a single exceptional lane sends the
// unmodified instruction to the normal interpreter.
fn half_vector(st:&mut [u8],i:FpInsn)->bool{
    enum Op {Multiply,Step(bool),Maximum(bool)}
    let (rd,rn,rm,q,broadcast,op)=match i{
        FpInsn::VThreeSame {half:true,scalar:false,u,a,opcode,rd,rn,rm,q,..}=>{
            let op=match(u,a,opcode){
                (true,false,0b11011)=>Op::Multiply,
                (false,_,0b11111)=>Op::Step(a),
                (false,_,0b11000|0b11110)=>Op::Maximum(!a),
                _=>return false,
            };
            (rd,rn,rm,q,None,op)
        }
        FpInsn::VIndexed{half:true,scalar:false,u:false,opcode:9,index,rd,rn,rm,q,..}=>
            (rd,rn,rm,q,Some(index as usize),Op::Multiply),
        _=>return false
    };
    let reg=|r:u8|off::V as usize+16*r as usize;
    let word=|i:usize|u16::from_le_bytes([st[i],st[i+1]]);
    let mut result=[0u8;16];
    let mut flags=0;
    for j in 0..if q {8}else{4}{
        let x=word(reg(rn)+j*2);
        let y=word(reg(rm)+broadcast.unwrap_or(j)*2);
        if x&0x7c00==0x7c00 || y&0x7c00==0x7c00 {return false;}
        let v=match op{
            Op::Multiply=>narrow16(expand16(x)*expand16(y),&mut flags),
            Op::Step(sqrt)=>{
                let product=expand16(x)*expand16(y);
                narrow16(if sqrt{(3.0-product)*0.5}else{2.0-product},&mut flags)
            }
            Op::Maximum(max)=>{
                // Sorting -0 below +0 also gives the correct signed tie.
                let key=|z:u16|if z&0x8000==0 {z^0x8000}else{!z};
                if (key(x)>key(y))==max {x}else{y}
            }
        };
        result[2*j..2*j+2].copy_from_slice(&v.to_le_bytes());
    }
    st[reg(rd)..reg(rd)+16].copy_from_slice(&result);
    if flags!=0{
        let at=off::FPSR as usize;
        let old=u32::from_le_bytes(st[at..at+4].try_into().unwrap());
        st[at..at+4].copy_from_slice(&(old|flags).to_le_bytes());
    }
    true
}

