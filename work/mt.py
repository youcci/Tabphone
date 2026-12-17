from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-machine/src/machine.rs'
s=p.read_text().replace("    /// With the cores in parallel, services the GPU only", """    /// Pin synchronous worker-owned block devices to core zero.
    pub fn bind_host_slot(&self, slot: usize) {
        self.board.borrow_mut().host_slots |= 1 << slot;
    }

    /// With the cores in parallel, services the GPU only""")
p.write_text(s)
p=src/'vetro-wasm/src/lib.rs'
s=p.read_text().replace('        Ok(i) => i as i32,\n        Err(e) => { vm.message = e; -1 }','''        Ok(i) => {
            vm.m.bind_host_slot(vm.disks[i as usize] as usize);
            i as i32
        }
        Err(e) => { vm.message = e; -1 }''',1)
p.write_text(s)
p=Path('Vetro/web/node/core-worker.mjs')
s=p.read_text().replace('    vetro_host: {','''    vetro_host: {
      // The board defers local disks to core zero, which owns the File objects.
      page_read: () => { throw new Error('disk read outside core zero'); },
      page_write: () => { throw new Error('disk write outside core zero'); },''')
p.write_text(s)
