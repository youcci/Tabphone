from pathlib import Path
src=Path('chron/release/check-arm64.mjs').read_text()
i=src.index('    // Nested counted loops')
t=Path('batchscan/check.txt').read_text()
Path('app/check-arm64.mjs').write_text(src[:i]+t+src[i:])
p=Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs')
s=Path('chron/release/sys_parity.rs').read_text()
i=s.index('/// The two tagged aliases compete')
p.write_text(s[:i]+Path('batchscan/native.txt').read_text()+'\n'+s[i:])
p=Path('Vetro/docs/specs/jit.md')
s=Path('chron/release/jit.md').read_text()
i=s.index('Regions with SIMD check')
p.write_text(s[:i]+'''The translator recognizes a seven-instruction horizontal 16.16 sampling
loop by its decoded operations and distinct registers. For a one-pixel
step and more than eight remaining samples, it may perform eight trips
after checking the 56-instruction budget, signed coordinate range and
both page translations. It retains each 32-bit load and store in order.
The final subtract supplies the lazy flags at the back edge. Failure
of any guard continues with the original body. Counted blocks and path
recording always retain the original instruction sequence.

'''+s[i:])
