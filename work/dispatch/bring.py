from pathlib import Path
src=Path('batchscan/release/check-arm64.mjs').read_text()
i=src.index('    // Sample a fixed-point')
Path('app/check-arm64.mjs').write_text(src[:i]+Path('dispatch/check.txt').read_text()+src[i:])
p=Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs')
s=Path('batchscan/release/sys_parity.rs').read_text()
i=s.index('/// Unsigned word counters')
p.write_text(s[:i]+Path('dispatch/native.txt').read_text()+'\n'+s[i:])
p=Path('Vetro/docs/specs/jit.md')
s=Path('batchscan/release/jit.md').read_text()
i=s.index('The translator recognizes a seven-instruction')
p.write_text(s[:i]+'''A loop that stores the same Q register four times with two pairs,
advances by 64 bytes, subtracts 64 from a separate 64-bit counter
and branches back on HI can run four iterations together. The
counter must exceed 256 and the limit must allow all 20 instructions.
One aligned writable translation must cover all 256 bytes. The fast
path issues the same ordered 64-bit stores as the paired transfers and
retains the last subtraction for NZCV. The ordinary body handles all
other cases, including counted blocks and path recording.

'''+s[i:])
