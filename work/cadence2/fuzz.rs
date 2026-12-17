#[test]
fn dense_page_discovery_matches_ordered_reference() {
    let mut random=0xd153a05bu32;
    let mut draw=||{
        random^=random<<13;
        random^=random>>17;
        random^=random<<5;
        random
    };
    let mut cases=0;
    for seed in 0..96 {
        let base=match seed%4 {0=>0,1=>0x200000000,2=>0xffff_8000_3940_0000,_=>u64::MAX-4095};
        let mut words=[0xd503201fu32;1024];
        for w in &mut words{
            let v=draw();
            *w=match if seed%8==0{30}else{v>>27}{
                0..=2=>0x54000000|(((v>>2)&0x7f)<<5),
                3=>0x34000000|((v&0x3f)<<5),
                4=>0x14000000|(v&0x3f),
                5=>0x94000000|(v&0x3f),
                6=>0xd65f03c0,
                7=>0xd4000001,
                8=>0,
                9=>0x54ffffe1,
                10=>0x37ffffa0,
                11=>0x14000000,
                12=>0xd61f0200,
                13=>0xd63f0200,
                14=>v,
                15=>0xd5381000,
                16=>0xf9400100,
                17=>0x4ea01c00,
                _=>0x91000400
            }
        }
        for i in 0..512{
            let target=SysTarget{el:(i%2)as u8,tbi0:i&2!=0,tbi1:i&4!=0,spsel:i&8!=0,fp:i&16!=0,cntk:(i&3)as u8,yields:i&32!=0,parallel:i&64!=0};
            let sys=(i%3!=0).then_some(target);
            let max=[0,1,2,7,32,63,64,65,128,256,1024,usize::MAX][i%12];
            let pc=base+match i%8{0=>0,1=>4092,2=>4088,3=>1,_=>(draw()&4092)as u64};
            let mut visits=Vec::new();
            let load=|a:u64|{
                assert_eq!(a>>12,base>>12);assert_eq!(a&3,0);
                if seed%7==1&&a&0x7c==0x38{None}else{Some(words[((a-base)>>2)as usize])}
            };
            let old=old_discover(pc,sys,max,|at|{visits.push(at);load(at)});
            let mut idx=0;
            let new=discover(pc,sys,max,|at|{assert_eq!(at,visits[idx]);idx+=1;load(at)});
            assert_eq!(idx,visits.len());
            compare(&old,&new);
            cases+=1;
        }
    }
    assert_eq!(cases,49152);
}
