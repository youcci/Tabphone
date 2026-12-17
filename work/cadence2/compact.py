from pathlib import Path
src=Path('cadence2/initial.rs').read_text()
a=src.index('    use std::collections::{BTreeMap, BTreeSet};',src.index('pub fn discover('))
b=src.index('    Some((Region { pc, bbs, sys }, sig))',a)
s=src[a:b]
s=s.replace('    use std::collections::{BTreeMap, BTreeSet};\n','')
start=s.index('    let mut decoded:')
end=s.index('    while let Some(s) = work.pop()',start)
s=s[:start]+'''    // A region never crosses its 4 KiB instruction page. Index each
    // aligned PC directly. Zero in the low bits denotes a hole, otherwise
    // they hold a one-based index into the densely packed decoded words.
    // A leader can be queued before its instruction is available.
    const LEADER: u16 = 1 << 15;
    let slot = |a:u64| (a as usize & 0xfff) >> 2;
    let mut page_map = [0u16;1024];
    let mut decoded = Vec::with_capacity(max.min(MAX_REGION));
    let mut leaders = vec![pc];
    let mut work = vec![pc];
    page_map[slot(pc)] = LEADER;
''' + s[end:]
start=s.index('            if a != s && decoded.contains_key')
end=s.index('            let Some(w)',start)
s=s[:start]+'''            let pos = slot(a);
            if page_map[pos] & !LEADER != 0 {
                // A straight-line run joined code reached via another path.
                if a != s && page_map[pos] & LEADER == 0 && leaders.len() < MAX_LEADERS {
                    page_map[pos] |= LEADER;
                    leaders.push(a);
                }
                break;
            }
''' +s[end:]
s=s.replace('            decoded.insert(a, (w, insn));','''            let ends = k != Kind::Linear || is_cond_branch(&insn);
            decoded.push((w,insn,ends));
            page_map[pos] |= decoded.len() as u16;''').replace('&& leaders.insert(t) {','''&& page_map[slot(t)] & LEADER == 0 {
                    page_map[slot(t)] |= LEADER;
                    leaders.push(t);''').replace('_ if is_cond_branch(&insn) => {','_ if ends => {')
s=s.replace('    if !decoded.contains_key(&pc) {','    if page_map[slot(pc)] & !LEADER == 0 {')
start=s.index('    let mut bbs = Vec::new();')
end=s.index('    Some((Region',start) if '    Some((Region' in s else len(s)
s=s[:start]+'''    leaders.retain(|&l| page_map[slot(l)] & !LEADER != 0);
    leaders.sort_unstable();
    let mut bbs = Vec::with_capacity(leaders.len());
    while let Some(l) = leaders.pop() {
        let mut bb = Bb { pc: l, insns: Vec::new(), words: Vec::new() };
        let mut a = l;
        while in_page(a) {
            let item = page_map[slot(a)];
            let index = item & !LEADER;
            if index == 0 || (a != l && item & LEADER != 0) {
                break;
            }
            if bb.insns.len() == MAX_BLOCK {
                page_map[slot(a)] |= LEADER;
                leaders.push(a);
                break;
            }
            let (w,insn,ends) = decoded[index as usize - 1];
            bb.insns.push(insn);
            bb.words.push(w);
            if ends { break; }
            a = a.wrapping_add(4);
        }
        bbs.push(bb);
    }
    bbs.sort_by_key(|b| b.pc);
    let mut sig = Vec::with_capacity(decoded.len()+bbs.len());
    for b in &bbs {
        sig.push(((b.pc & 0xfff) as u32) << 16 | b.insns.len() as u32);
        sig.extend_from_slice(&b.words);
    }
'''
Path('cadence2/release/translate.rs').write_text(src[:a]+s+src[b:])
