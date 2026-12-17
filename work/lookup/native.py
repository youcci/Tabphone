from pathlib import Path
import re,subprocess
src=Path('lookup/base/sys_parity.rs').read_text()
raw=subprocess.check_output(['/opt/homebrew/opt/llvm/bin/llvm-mc','-triple=aarch64','-show-encoding','lookup/aliases.s'],text=True)
words=[]
for line in raw.splitlines():
 m=re.match(r'(.*)// encoding: \[([x0-9,a-f]+)\]',line)
 if m:
  w=int.from_bytes(bytes(int(p,16) for p in m[2].split(',')),'little')
  words.append('        0x%08x, // %s'%(w,' '.join(m[1].split())))
assert len(words)==20
s='''/// Access one Normal page through two different top-byte tags so both
/// ways are populated. Repeat at its edge with an unmapped page just
/// beyond it. The fast path must still respect alignment and the range
/// of each pair, SIMD access and ordered scalar transfer.
#[test]
fn second_way_observes_alignment_and_faults() {
    let prog = [
WORDS
        0x14000000, // b .
    ];
    for shared in [true, false] {
        SHARED.set(Some(shared));
        CFG.set(Some((1, 1, true)));
        compare_near_unmapped_page_with(&prog, &[0x100, 0xff0, 0xff8], |cpu| {
            cpu.sys.tcr_el1 |= 1 << 37;
            cpu.sys.cpacr_el1 = 0b11 << 20;
        });
        CFG.set(None);
        SHARED.set(None);
    }
}

fn compare_near_unmapped_page(prog: &[u32], offsets: &[u64]) {
    compare_near_unmapped_page_with(prog, offsets, |_| {});
}

fn compare_near_unmapped_page_with(prog: &[u32], offsets: &[u64], prepare: impl Fn(&mut Cpu)) {
'''.replace('WORDS','\n'.join(words))
src=src.replace('fn compare_near_unmapped_page(prog: &[u32], offsets: &[u64]) {\n',s)
a=src.index('fn compare_near_unmapped_page_with(')
b=src.index('        cpu.sys.sctlr_el1 &= !sctlr::A;',a)
src=src[:b]+'        prepare(&mut cpu);\n'+src[b:]
Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs').write_text(src)
