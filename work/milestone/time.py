from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src')
s=Path('milestone/base/machine.rs').read_text()
a=s.index('    let mut s = c / 5 * 8;')
b=s.index('\n}',a)
s=s[:a]+'''    // ceil(c * 8 / 5), splitting off the quotient to avoid overflow.
    c / 5 * 8 + (c % 5 * 8).div_ceil(5)'''+s[b:]
s=s.replace('    #[test]\n    fn counter_at_62_5_mhz()', '''    #[test]
    fn step_deadlines_match_wide_arithmetic() {
        for c in (0..4096).chain(counter(u64::MAX)-32..=counter(u64::MAX)+32).chain([u64::MAX]){
            let want=(u128::from(c)*8).div_ceil(5);
            assert_eq!(steps_for(c),u64::try_from(want).unwrap_or(u64::MAX));
        }
    }

    #[test]
    fn counter_at_62_5_mhz()''')
(src/'machine.rs').write_text(s)
s=Path('milestone/base/parallel.rs').read_text()
s=s.replace('            limit = limit.min(core_steps(&cell.cores, at - now));','''            // The exact share is relevant only when a deadline could
            // shorten this run. Even one active core gets at least this
            // many instructions. Avoid counting CPUs on cold single steps.
            let distance = at - now;
            if left>1 && distance / (cell.cores.slots.len() as u64) < left {
                limit = limit.min(core_steps(&cell.cores, distance));
            }''')
s=s.replace('''    let s = (u128::from(dist) * u128::from(running)).div_ceil(u128::from(n));
    u64::try_from(s).unwrap_or(u64::MAX)''','''    scaled_steps(dist,running,n)
}

fn scaled_steps(dist:u64,running:u64,n:u64)->u64 {
    // At most u32::MAX cores. Remainder times running fits in u64
    // and ceil(dist * running / n) never exceeds dist.
    debug_assert!((1..=n).contains(&running) && n<=u32::MAX as u64);
    if running==n {return dist;}
    (dist/n)*running + ((dist%n)*running).div_ceil(n)''')
s=s.replace('    #[test]\n    fn a_far_timer_deadline_does_not_overflow_the_jit_budget()', '''    #[test]
    fn core_shares_match_wide_arithmetic() {
        for n in 1..=64u64{
            for running in 1..=n{
                for dist in [0,1,n-1,n,n+1,1234567,u64::MAX/2,u64::MAX-1,u64::MAX]{
                    let expected=(dist as u128 * running as u128).div_ceil(n as u128);
                    assert_eq!(scaled_steps(dist,running,n) as u128,expected);
                }
            }
        }
    }

    #[test]
    fn a_far_timer_deadline_does_not_overflow_the_jit_budget()''')
(src/'machine/parallel.rs').write_text(s)
s=Path('milestone/base/step.rs').read_text().replace('let insn = decode(raw);','let insn = decode_fetched(raw);')
i=s.index('impl Cpu {')
s=s[:i]+'''// Cold instructions and interpreter boundaries repeat while the region JIT
// warms. Key by the freshly fetched instruction word, never by PC. Permission
// checks, self-modifying code and CPU state remain on the execution path.
#[inline]
fn decode_fetched(raw:u32) -> Insn {
    #[cfg(target_arch="wasm32")]
    {
        use std::cell::Cell;
        thread_local! {
            static WORDS:Box<[Cell<Option<(u32,Insn)>>]>=vec![Cell::new(None);8192].into_boxed_slice();
        }
        WORDS.with(|slots| {
            let item=&slots[(raw.wrapping_mul(0x9e3779b1)>>19) as usize];
            if let Some((word,insn))=item.get() && word==raw {return insn;}
            let insn=decode(raw);
            item.set(Some((raw,insn)));
            insn
        })
    }
    #[cfg(not(target_arch="wasm32"))]
    decode(raw)
}

'''+s[i:]
Path('Vetro/crates/vetro-cpu/src/sys/step.rs').write_text(s)
