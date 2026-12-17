fn pair<const N:usize>(bus:&mut impl SysBus,regs:&TranslationRegs,p:u64)->Option<[u8;N]>{
    if p==0||p>=1<<48{return None}
    let mut b=[0;N];
    read(bus,regs,p,&mut b)?;
    Some(b)
}
fn get(b:&[u8],i:usize)->u64{u64::from_le_bytes(b[i..i+8].try_into().unwrap())}
fn render_values(cpu:&Cpu,bus:&mut impl SysBus,pc:u64)->Option<Vec<u64>>{
    if cpu.x[21]==0||cpu.x[21]!=cpu.x[0]{return None}
    let regs=translation_regs(cpu);
    let b=pair::<152>(bus,&regs,cpu.x[21])?;
    let key=get(&b,96);
    let k=if key&1!=0 {key} else if let Some(keys)=pair::<12>(bus,&regs,key){get(&keys,4)}else{0};
    let mut data=vec![pc,regs.ttbr0 & 0x0000fffffffff000,cpu.x[19],cpu.x[20],SEEN.load(Ordering::Relaxed) as u64,key,k,get(&b,8),get(&b,104)];
    if let Some(t)=pair::<56>(bus,&regs,get(&b,40)){
        data.extend_from_slice(&[get(&t,16),get(&t,32),get(&t,40),get(&t,48)]);
    }else{data.extend_from_slice(&[0;4]);}
    if pc==0x18447abe0&& let Some(d)=pair::<32>(bus,&regs,cpu.x[21]+152){
        for i in [0,8,16,24]{data.push(get(&d,i));}
    }else{data.extend_from_slice(&[0;4]);}
    for i in [48,112,120,128] {
        let p=get(&b,i);
        let mut v=[0u64;19];
        if let Some(d)=pair::<24>(bus,&regs,p) {
            v[0]=get(&d,0)&0xffffffffff;
            v[1]=get(&d,8)>>32;
            v[2]=get(&d,16)&0xffffffff;
            if v[0]==0x1e2258ac0 && v[1]==64 && matches!(v[2],1|2|4|16){
                let mut values=[0;128];
                let n=v[2] as usize;
                if read(bus,&regs,p+24,&mut values[..8*n]).is_some(){
                    for j in 0..n{v[3+j]=get(&values,j*8);}
                }
            }
        }
        data.extend_from_slice(&v);
    }
    Some(data)
}
