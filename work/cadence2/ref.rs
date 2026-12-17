
fn compare(a:&Option<(Region,Vec<u32>)>,b:&Option<(Region,Vec<u32>)>){
    match (a,b){
        (Some((a,x)),Some((b,y)))=>{
            assert_eq!(a.pc,b.pc);assert_eq!(a.sys,b.sys);
            assert_eq!(x,y);
            assert_eq!(a.bbs.len(),b.bbs.len());
            for (p,q) in a.bbs.iter().zip(&b.bbs){
                assert_eq!(p.pc,q.pc);
                assert_eq!(p.words,q.words);
                assert_eq!(p.insns,q.insns);
            }
        }
        (None,None)=>{}
        _=>panic!("region mismatch")
    }
}
fn old_discover(
    pc: u64,
    sys: Option<SysTarget>,
    max: usize,
    mut fetch: impl FnMut(u64) -> Option<u32>,
) -> Option<(Region, Vec<u32>)> {
    use std::collections::{BTreeMap, BTreeSet};
    if !pc.is_multiple_of(4) {
        return None;
    }
    let page = pc >> 12;
    let in_page = |a: u64| a >> 12 == page && a.is_multiple_of(4);
    // Block starts from the branches; the others (at most MAX_REGION / MAX_BLOCK)
    // are added by splitting the long blocks: all stay below
    // MAX_ENTRIES and every base block can act as an entry.
    const MAX_LEADERS: usize = MAX_ENTRIES - MAX_REGION / MAX_BLOCK;
    let mut decoded: BTreeMap<u64, (u32, Insn)> = BTreeMap::new();
    let mut leaders: BTreeSet<u64> = BTreeSet::new();
    let mut work = vec![pc];
    leaders.insert(pc);
    while let Some(s) = work.pop() {
        let mut a = s;
        while in_page(a) && decoded.len() < max {
            if a != s && decoded.contains_key(&a) {
                // Code already seen: a start (if there is room; otherwise the
                // base block repeats it).
                if leaders.len() < MAX_LEADERS {
                    leaders.insert(a);
                }
                break;
            }
            if decoded.contains_key(&a) {
                break;
            }
            let Some(w) = fetch(a) else { break };
            let insn = vetro_cpu::decode(w);
            let k = kind_in(&insn, sys);
            if k == Kind::Unsupported || (k == Kind::Svc && a == pc) {
                break;
            }
            decoded.insert(a, (w, insn));
            let mut follow = |t: u64| {
                if in_page(t) && leaders.len() < MAX_LEADERS && leaders.insert(t) {
                    work.push(t);
                }
            };
            match k {
                Kind::Svc => break,
                Kind::Branch => {
                    if let Some(t) = direct_target(&insn, a, sys) {
                        follow(t);
                    }
                    break;
                }
                _ if is_cond_branch(&insn) => {
                    let t = direct_target(&insn, a, sys).expect("direct branch");
                    follow(t);
                    follow(a.wrapping_add(4));
                    break;
                }
                _ => {}
            }
            a = a.wrapping_add(4);
        }
    }
    if !decoded.contains_key(&pc) {
        return None;
    }
    // Base blocks: from every start, up to a branch, another start or
    // a hole; at most MAX_BLOCK instructions (then a new start).
    let mut bbs = Vec::new();
    let mut todo: Vec<u64> = leaders.iter().copied().filter(|l| decoded.contains_key(l)).collect();
    let mut seen: BTreeSet<u64> = todo.iter().copied().collect();
    while let Some(l) = todo.pop() {
        let mut bb = Bb { pc: l, insns: Vec::new(), words: Vec::new() };
        let mut a = l;
        while let Some(&(w, insn)) = decoded.get(&a) {
            if a != l && leaders.contains(&a) {
                break;
            }
            if bb.insns.len() == MAX_BLOCK {
                if seen.insert(a) {
                    leaders.insert(a);
                    todo.push(a);
                }
                break;
            }
            bb.insns.push(insn);
            bb.words.push(w);
            if kind_in(&insn, sys) != Kind::Linear || is_cond_branch(&insn) {
                break;
            }
            a = a.wrapping_add(4);
        }
        bbs.push(bb);
    }
    bbs.sort_by_key(|b| b.pc);
    let mut sig = Vec::new();
    for b in &bbs {
        sig.push(((b.pc & 0xfff) as u32) << 16 | b.insns.len() as u32);
        for i in 0..b.insns.len() as u64 {
            sig.push(decoded[&(b.pc + 4 * i)].0);
        }
    }
    Some((Region { pc, bbs, sys }, sig))
}

