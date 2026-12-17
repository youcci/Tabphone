fn render_values(cpu:&Cpu,bus:&mut impl SysBus,pc:u64)->Option<Vec<u64>>{
    let regs=translation_regs(cpu);
    let mut data=vec![0u64;48];
    data[0]=pc;data[1]=regs.ttbr0 & 0x0000fffffffff000;data[2]=SEEN.load(Ordering::Relaxed) as u64;
    let layer=match pc {
        0x1843af92c=> {
            data[3]=cpu.x[19];data[4]=cpu.x[22];data[5]=cpu.x[24];
            let b=pair::<64>(bus,&regs,cpu.x[19])?;
            data[6]=get(&b,48);
            let d=pair::<40>(bus,&regs,get(&b,8))?;
            data[7]=get(&d,8)>>32;data[8]=get(&d,24);
            let key=get(&d,32);data[9]=key;
            if key&1==0&&let Some(keys)=pair::<12>(bus,&regs,key){data[10]=get(&keys,4);}
            let n=cpu.x[22] as usize;
            if (1..=16).contains(&n){
                let mut vals=[0;256];
                read(bus,&regs,cpu.x[21],&mut vals[..n*16])?;
                for j in 0..n*2{data[16+j]=get(&vals,j*8);}
            }
            return Some(data);
        },
        0x1843b467c=>{
            let b=pair::<144>(bus,&regs,cpu.x[21])?;
            data[3]=cpu.x[21];
            for (j,i) in [36,38].into_iter().enumerate(){data[5+j]=b[i] as u64;}
            data[7]=get(&b,48);
            data[8]=get(&b,104);
            if let Some(content)=pair::<16>(bus,&regs,data[8]){data[9]=content[12] as u64;data[10]=get(&content,0);}
            for j in 0..6{data[16+j]=get(&b,56+8*j);}
            if let Some(att)=pair::<312>(bus,&regs,get(&b,136)){
                for (j,o) in [168,176,192,304].into_iter().enumerate(){data[22+j]=get(&att,o);}
                if let Some(xform)=pair::<152>(bus,&regs,get(&att,16)){
                    for j in 0..16{data[32+j]=get(&xform,24+8*j);}
                }
            }
            cpu.x[22]
        },
        _=>{
          data[3]=cpu.x[2];
          cpu.x[0]
        }
    };
    data[4]=layer;
    if let Some(ob)=pair::<24>(bus,&regs,layer)
        &&let Some(params)=pair::<160>(bus,&regs,get(&ob,16)) {
        for j in 0..6{data[26+j]=get(&params,88+8*j);}
        data[11]=get(&params,152);
    }
    Some(data)
}
