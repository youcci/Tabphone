from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/carryseed.rs')
s=src.read_text()
a=s.index('    let hash =')
b=s.index('    // Read through',a)
s=s[:a]+'''    if fingerprint(&code)!=[0xcbfe467983a83079,0xd1271cf5d9cf2f01,0xfd2784d32dfc8f4c,0xe8b2f3b440215d20] {
        return None;
    }
'''+s[b:]
a=s.index('fn compute')
s=s[:a]+'''// Four interleaved streams avoid a long chain of dependent multiplies.
// Rechecking all 368 instructions also catches a remap to the same PA.
fn fingerprint(code:&[u8;0x5c0])->[u64;4] {
    let mut hash=[0xcbf29ce484222325u64;4];
    for line in code.chunks_exact(32) {
        for (h,bytes) in hash.iter_mut().zip(line.chunks_exact(8)) {
            *h=(*h^u64::from_le_bytes(bytes.try_into().unwrap())).wrapping_mul(0x100000001b3);
        }
    }
    hash
}

'''+s[a:]
src.write_text(s)
