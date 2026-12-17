exec(open('chron/stats.py').read().split('code=Path')[0])
p=base/'Vetro/crates/vetro-machine/src/machine/parallel.rs'
s=p.read_text()
def sub(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
sub('    hints: Arc<[(u64, u8)]>,','''    hints: Arc<[(u64, u8)]>,
    // Captured on this core's own thread. The engine cannot cross threads.
    learned: Vec<(u64, u8)>,''')
sub('        self.core.jit = None;', '''        if let Some(jit) = self.core.jit.take() {
            self.learned = jit.hot_starts();
        }''')
sub('                hints: hints.clone(),','''                hints: hints.clone(),
                learned: Vec::new(),''')
sub('pub fn stop_parallel(&mut self, others: Vec<Core>)','pub fn stop_parallel(&mut self, mut others: Vec<Core>)')
sub('            self.keep_hot(j);\n        }\n        self.jit = core0.jit', '''            for worker in &mut others {
                self.hot_carry.append(&mut worker.learned);
            }
            self.keep_hot(j);
        }
        self.jit = core0.jit''')
p.write_text(s)
