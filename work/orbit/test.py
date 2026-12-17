from pathlib import Path
import subprocess as sp
def ops(name):
 insns=[l.strip() for l in Path('orbit/'+name+'.s').read_text().splitlines() if l.startswith(' ')]
 words=sum([l.split()[1:] for l in sp.check_output(['otool','-t','orbit/'+name+'.o'],text=True).splitlines()[2:]],[])
 assert len(insns)==len(words)
 return list(zip(words,insns))
src=Path('orbit/sys_parity.rs').read_text()
a=src.index('    let mut cases = 0;',src.index('fn scalar_runs_keep_'))
b=src.index('/// MSR DAIFClr',a)
t=src[a:b].replace('cpu.sys.sctlr_el1 &= !sctlr::A;', 'cpu.sys.sctlr_el1 &= !sctlr::A;\n        cpu.sys.cpacr_el1 = 3 << 20;').replace('for offset in [0xff0, 0xff1]','for offset in [0x100, 0x103, 0x1000, 0x1010, 0x1030, 0x1048]').replace('assert!(want.events.len() >= 40);','assert_eq!(want.events.is_empty(), offset <= 0x1000);')
t='''/// Mixed widths and post/pre-indexed bases. Compare both the aligned
/// fast path and the fallback (unaligned and faults at several transfer
/// positions) including vector lanes, writeback and earlier stores.
#[test]
fn mixed_runs_match_each_writeback_and_fault() {
    let prog = [
'''+''.join('        0x'+w+('_u32' if i==0 else '')+', // '+s+'\n'for i,(w,s) in enumerate(ops('program'))) + '    ];\n'+t
Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs').write_text(src[:b]+t+src[b:])
src=Path('orbit/check-arm64.mjs').read_text()
a=src.index('    // Save 16 X registers')
b=src.index('    // Exercise the real system instruction',a)
s=src[a:b]
t='''    // Integer, scalar FP and Q transfers with a changing base. Initialize
    // the upper lanes before each scalar load so missing zeroing is visible.
    for(const offset of [0,0xfe0,0xfc0]){
'''+s[s.index('      const pairs'):s.index('        const words')].replace('const pairs=', 'const mixed=')+'''        const words=[
'''+''.join('          0x'+w+', // '+ins+'\n'for w,ins in ops('browser'))+'''        ];
        words[4]=0xf2800001|((offset+80)<<5);
        const start=9;
'''+s[s.index('        if(!m.loadRaw'):s.index('      assert.ok(pairs.jitSteps')]+'''      assert.ok(mixed.jitSteps>mixed.iterations*27);
      const last=1+3*(mixed.iterations-1);
      const d0=0x4444444444444444n,d1=0xa5a5a5a5a5a5a5a5n,d2=0x3333333333333333n;
      for(const [reg,expected] of [[3,last+3],[7,0xffffffffffffffffn],[9,0x40100018+offset],
          [11,last],[12,0xffffffffffffff80n],[13,258],[14,last],[15,0xffffffffffffff80n],
          [16,258],[17,0],[18,d0],[20,0xa5a5a5a5],[21,0],[22,d2],[23,d2],[24,d2],[25,0x40100000+offset]]){
        const word=mixed.regs.match(new RegExp('x'+reg+'\\\\s+([0-9a-f]+)'));
        assert.ok(word,mixed.regs);
        assert.equal(BigInt('0x'+word[1]),BigInt(expected),'offset '+offset+' x'+reg);
      }
      if(!offset)console.log(name,'mixed transfer median 65,536 iterations',mixed.ms.toFixed(2),'ms');
    }
'''
Path('app/check-arm64.mjs').write_text(src[:a]+t+src[a:])
