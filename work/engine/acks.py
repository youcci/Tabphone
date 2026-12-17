from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src')
s=Path('engine/base/board.rs').read_text()
s=s.replace('    pub sleep: Mutex<()>,','    pub sleeping: AtomicBool,\n    pub sleep: Mutex<()>,').replace('                    sleep: Mutex::new(()),','                    sleeping: AtomicBool::new(false),\n                    sleep: Mutex::new(()),')
s=s.replace('''        let _g = lock(&s.sleep);
        s.wake.notify_all();''','''        // Every waiter publishes sleeping before rechecking the kick
        // counter under sleep. In the SeqCst order either it sees this
        // increment, or we see sleeping and serialize with its wait.
        if s.sleeping.load(Ordering::SeqCst) {
            let _g = lock(&s.sleep);
            s.wake.notify_all();
        }''')
s=s.replace('''    /// Posts `r` to every other core that is on, kicking them; returns the
    /// count each must reach (`(core, posted)`), for [`Cores::acked`].
    pub fn broadcast(&self, from: usize, r: Request) -> Vec<(usize, u64)> {
        let mut out = Vec::new();''','''    /// Post to every other powered core, appending the counts to the
    /// caller's pending acknowledgements without a temporary allocation.
    pub fn broadcast(&self, from: usize, r: Request, out: &mut Vec<(usize, u64)>) {''')
s=s.replace('        out\n    }\n\n    /// True if every core in', '    }\n\n    /// True if every core in')
for expr in ['Tlbi(local, xt)','Watch(page)']:
 s=s.replace('let w = self.cell.cores.broadcast(self.core, Request::'+expr+');\n            self.waits.extend(w);','self.cell.cores.broadcast(self.core, Request::'+expr+', self.waits);')
assert 'let w = self.cell.cores.broadcast' not in s and 'out: &mut Vec<(usize, u64)>' in s
assert 'if s.sleeping.load' in s
(src/'board.rs').write_text(s)
s=Path('engine/base/parallel.rs').read_text()
s=s.replace('    waits: Vec<(usize, u64)>,','    waits: Vec<(usize, u64)>,\n    /// Swap this empty buffer with the inbox instead of freeing it on every TLBI.\n    incoming: Vec<Request>,').replace('            waits: Vec::new(),','            waits: Vec::new(),\n            incoming: Vec::new(),')
s=s.replace('''        let reqs = cores.take(self.idx);
        if reqs.is_empty() {
            return;
        }
        for r in &reqs {''','''        let slot = &cores.slots[self.idx];
        if !slot.has_requests() {
            return;
        }
        // Only this core drains its published requests. Keep the queue
        // unlocked during invalidation so another sender can post.
        debug_assert!(self.incoming.is_empty());
        core::mem::swap(&mut self.incoming, &mut *crate::board::lock_slot(&slot.inbox));
        for r in &self.incoming {''').replace('        cores.done(self.idx, reqs.len());','        cores.done(self.idx, self.incoming.len());\n        self.incoming.clear();')
assert s.count('let g = crate::board::lock_slot(&slot.sleep);')==3
s=s.replace('let g = crate::board::lock_slot(&slot.sleep);','slot.sleeping.store(true, Ordering::SeqCst);\n                let g = crate::board::lock_slot(&slot.sleep);')
for pattern in ['                    naps += 1;\n                }','                let _ = slot.wake.wait_timeout(g, Duration::from_millis(20));\n            }','slot.wake.wait_timeout(g, if main { MAIN_WAIT } else { Duration::from_millis(20) });\n                }']:
 assert s.count(pattern)==1
 s=s.replace(pattern,pattern+'\n                slot.sleeping.store(false, Ordering::SeqCst);')
assert s.count('sleeping.store(')==6
(src/'machine/parallel.rs').write_text(s)
