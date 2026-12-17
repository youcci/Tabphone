from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/helper.rs')
s=Path('stretch/round-helper.rs').read_text()
s=s.replace('''    for j in 0..lanes {
        let x = word(reg(rn) + j * 2);
        let y = word(reg(rm) + broadcast.unwrap_or(j) * 2);
''','''    let mut previous = 0;
    for j in 0..lanes {
        let x = word(reg(rn) + j * 2);
        let y = word(reg(rm) + broadcast.unwrap_or(j) * 2);
        // Graphics code often pads an H vector with three identical
        // lanes. The flags are cumulative and already included. Never
        // reuse a two-input result if the lane also reads its accumulator.
        let pair = u32::from(x) | (u32::from(y) << 16);
        if j != 0 && pair == previous && !matches!(op, Op::Accumulate(_)) {
            result[2 * j] = result[2 * j - 2];
            result[2 * j + 1] = result[2 * j - 1];
            continue;
        }
        previous = pair;
''')
s=s.replace('''            cpu.fpcr = if n % 4 == 0 { 1 << 22 } else { 0 };''','''            if n % 4 == 1 {
                // Same (x,y) in lanes 1..3, including infinities and
                // signed zeros. Leave V6 distinct to check FMLA aliases.
                let repeated = [0x7c00, 0x8000, 0x7e01, 0x3800, 0x0001, 0x3c00][n / 4 % 6];
                for r in [5, 7, 16] {
                    cpu.v[r] = (cpu.v[r] & 0xffff) | repeated * 0x0001_0001_0001_0000u128;
                }
            }
            cpu.fpcr = if n % 4 == 0 { 1 << 22 } else { 0 };''')
src.write_text(s)
