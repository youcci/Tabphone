    #[test]
    fn region_page_index_distinguishes_holes_and_joins() {
        // Fall through into the return first, then reach the middle of
        // that run from the other arm. The join starts a separate block
        // even though the instruction was already decoded.
        let words = [
            0x540000a0, // b.eq +20
            0x91000400, // add x0, x0, #1
            0x91000400,
            0xd65f03c0, // ret
            0,
            0x17fffffd, // b -12
        ];
        for base in [0x1000, 0xffff_8000_0000_0000] {
            let mut visits = Vec::new();
            let (r, sig) = discover(base, None, MAX_REGION, |a| {
                let i = ((a - base) / 4) as usize;
                visits.push(i);
                words.get(i).copied()
            }).unwrap();
            assert_eq!(visits, [0,1,2,3,5]);
            assert_eq!(r.bbs.iter().map(|b| b.pc-base).collect::<Vec<_>>(),[0,4,8,20]);
            assert_eq!(sig, [1,words[0],0x40001,words[1],0x80002,words[2],words[3],0x140001,words[5]]);
            // Marking an unreachable target as a leader must not
            // manufacture a decoded word at that position.
            let (r, sig) = discover(base, None, MAX_REGION, |a| {
                let i = ((a - base) / 4) as usize;
                (i < 5).then(|| words[i])
            }).unwrap();
            assert_eq!(r.bbs.len(),2);
            assert_eq!(sig, [1,words[0],0x40003,words[1],words[2],words[3]]);
        }
    }

    #[test]
    fn page_index_splits_long_runs_and_stops_before_wrap() {
        let nop = 0xd503201f;
        for page in [0, u64::MAX - 4095] {
            let pc = page + (4096 - 4 * (MAX_BLOCK as u64 + 2));
            let mut calls = 0;
            let (r,sig) = discover(pc,None,usize::MAX,|a|{
                assert_eq!(a >> 12, page >> 12);
                calls+=1;
                Some(nop)
            }).unwrap();
            assert_eq!(calls,MAX_BLOCK+2);
            assert_eq!(r.bbs.len(),2);
            assert_eq!(r.bbs[0].words,vec![nop;MAX_BLOCK]);
            assert_eq!(r.bbs[1].words,[nop,nop]);
            assert_eq!(&sig[MAX_BLOCK+1..], &[0x0ff80002,nop,nop]);
        }
        let mut calls=0;
        assert!(discover(0,None,0,|_|{calls+=1;Some(nop)}).is_none());
        assert_eq!(calls,0);
    }

