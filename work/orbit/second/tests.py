from pathlib import Path
src=Path('orbit/check-way.mjs').read_text()
s=src.replace('''    for(const offset of [0,-1,0xfe0,0xfc0]){
      const mixed=await page.evaluate(async offset=>{''','''    for(const [offset,conflict] of [[0,false],[0,true],[0xfe0,false],[0xfc0,true]]){
      const mixed=await page.evaluate(async({offset,conflict})=>{''').replace('if(offset===-1){','if(conflict){').replace('          offset=0;\n','').replace('''      },offset);
      const origin=0x40100000+Math.max(0,offset);''','''      },{offset,conflict});
      const origin=0x40100000+offset;''').replace("if(offset<=0)console.log(name,offset?'conflicting'", "if(!offset)console.log(name,conflict?'conflicting'")
Path('app/check-arm64.mjs').write_text(s)
src=Path('orbit/thermal/sys_parity.rs').read_text()
a=src.index('fn tlbi_forgets_the_second_tlb_way() {')
b=src.index('    let prog = [',a)
c=src.index('    const TAG:',b)
d=src.index('/// Inline pairs and Qs',c)
s=src[:a]+'''fn tlbi_forgets_the_second_tlb_way() {
    check_second_way_remap(false);
}

/// Grouped transfers check the second way inline. Alternate the tagged and
/// untagged bases before remapping, then check both mixed-width loads.
#[test]
fn tlbi_forgets_grouped_transfers_in_both_ways() {
    check_second_way_remap(true);
}

fn check_second_way_remap(grouped: bool) {
'''+src[src.index('    let l3 =',a):b]+'''    let mut prog = vec![
'''+src[src.index('        0xf9400024u32',b):c]+'''    if grouped {
        // Add an aligned LDRB at +1 to each LDR. Insert from the end to
        // preserve the indices. Adjust the loop backedge by two words.
        prog[3] = 0xb5ffff53; // cbnz x19, top
        prog.insert(11, 0x39400451); // ldrb w17, [x2,#1]
        prog.insert(10, 0x39400430); // ldrb w16, [x1,#1]
        prog.insert(2, 0x3940044f); // ldrb w15, [x2,#1]
        prog.insert(1, 0x3940042e); // ldrb w14, [x1,#1]
    }
'''+src[c:d].replace('        let (got, s) = run_jit(cpu, &ram, seed);','''        if grouped {
            assert_eq!(want.cpu.x[14..18], [0x11, 0x11, 0x22, 0x22]);
        }
        let (got, s) = run_jit(cpu, &ram, seed);''')+src[d:]
Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs').write_text(s)
