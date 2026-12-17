from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/machine/parallel.rs')
out=Path('span/release')
s=src.read_text()
exec(Path('span/merge.py').read_text().split('s=p.read_text()')[1].split('p.write_text(s)')[0])
capture='''        let jit = self.jit.take();
        if let Some(j) = jit.as_deref() {
            self.keep_hot(j);
        }
'''
sub(capture,'')
a='        let smp = self.smp.as_ref().expect("several cores");\n        // The shared clock'
sub(a,capture+a)
sub('''        let hints: Arc<[(u64, u8)]> =
            self.hot_seed.iter().chain(&self.hot_carry).copied().take(131072).collect();''','''        let hints = worker_hints(&self.hot_seed, &self.hot_carry);''')
sub('/// A core other than 0 running on a host thread of its own', '''// All secondary cores use the same immutable hints. Count a region only
// once even when both the restored checkpoint and this run contributed it.
// If the list fills up, sample across the sorted addresses so that high
// addresses (including kernel code) still get a share.
fn worker_hints(seed: &[(u64, u8)], learned: &[(u64, u8)]) -> Arc<[(u64, u8)]> {
    const LIMIT: usize = 131072;
    let mut keys = Vec::with_capacity(seed.len() + learned.len());
    keys.extend_from_slice(seed);
    keys.extend_from_slice(learned);
    keys.sort_unstable();
    keys.dedup();
    let n = keys.len();
    if n > LIMIT {
        for i in 0..LIMIT {
            keys[i] = keys[(i as u64 * n as u64 / LIMIT as u64) as usize];
        }
        keys.truncate(LIMIT);
    }
    keys.into()
}

/// A core other than 0 running on a host thread of its own''')
t='''    #[test]
    fn workers_return_distinct_starts_and_receive_the_combined_hints() {
        struct HintJit(Vec<(u64,u8)>);

        impl SysJitDyn for HintJit {
            fn run(&mut self, _: &mut Cpu, _: &mut Mmu, _: &mut dyn vetro_jit::SysPhys, _: u64) -> vetro_jit::SysRun {
                unreachable!()
            }
            fn stats(&self) -> vetro_jit::SysJitStats { Default::default() }
            fn set_stops(&mut self, _: &[u64]) {}
            fn set_yields(&mut self, _: bool) {}
            fn hot_starts(&self) -> Vec<(u64,u8)> { self.0.clone() }
        }

        let mut m=machine_with(4, &[0x14000000]);
        m.set_jit(Some(Box::new(HintJit(vec![(4,1)]))));
        m.jit_seed_hot(&[(12,1), (4,1), (12,1)]);
        let mut workers=m.start_parallel().unwrap();
        assert_eq!(&*workers[0].hints, &[(4,1),(12,1)]);
        workers[0].set_jit(Some(Box::new(HintJit(vec![(4,1),(8,1)]))));
        workers[1].set_jit(Some(Box::new(HintJit(vec![(8,1),(8,2)]))));
        m.request_stop();
        for w in &mut workers {
            w.drop_jit();
            w.drop_jit();
        }
        m.stop_parallel(workers);
        // A seed alone is not evidence that this run compiled a region.
        assert_eq!(m.jit_hot_starts(),vec![(4,1),(8,1),(8,2)]);
        let workers=m.start_parallel().unwrap();
        for w in &workers {
            assert_eq!(&*w.hints, &[(4,1),(8,1),(8,2),(12,1)]);
        }
        m.request_stop();
        m.stop_parallel(workers);
    }

    #[test]
    fn worker_hint_limit_includes_high_addresses_on_wasm32() {
        let keys:Vec<_>=(0..131072u64).map(|i|(4*i,1u8)).collect();
        let high:Vec<_>=keys.iter().map(|(pc,fl)|(pc | (1u64<<63),*fl)).collect();
        let hints=worker_hints(&keys,&high);
        assert_eq!(hints.len(),131072);
        assert_eq!(hints[65536],high[0]);
        assert!(hints.windows(2).all(|p|p[0]<p[1]));
    }

'''
sub('    /// A JIT that notes when it is dropped.',t+'    /// A JIT that notes when it is dropped.')
(out/'parallel.rs').write_text(s)
