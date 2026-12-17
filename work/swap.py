from pathlib import Path
p=Path('Vetro/crates/vetro-wasm/src/lib.rs')
s=p.read_text().replace('pub mod disk;', 'pub mod disk;\n#[cfg(target_arch="wasm32")]\nmod page_disk;')
i=s.index('/// Adds a virtio-blk disk of `size` bytes')
s=s[:i]+'''/// Adds an ephemeral secondary paging device in the single-machine worker.
#[cfg(target_arch="wasm32")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tabphone_swap(vm: *mut Vm) -> i32 {
    // SAFETY: called immediately after construction on the owning thread.
    let vm = unsafe { &mut *vm };
    if !vm.disks.is_empty() { return -1; }
    match vm.add_disk(Box::new(page_disk::PageDisk(3u64 << 30)), false) {
        Ok(i) => i as i32,
        Err(e) => { vm.message = e; -1 }
    }
}

'''+s[i:];p.write_text(s)
p=Path('Vetro/web/node/vetro.mjs')
s="import { pageDisk } from './page-disk.mjs';\n"+p.read_text()
s=s.replace('    vetro_host: {\n','    vetro_host: {\n      ...pageDisk(() => exports.memory),\n',1).replace('  addDisk(size, {','''  addPageDisk() {
    if (this.#x.tabphone_swap(this.#vm) !== 0) throw new Error('Cannot create temporary paging disk.');
  }

  addDisk(size, {''')
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace('let machine, disks, ram','let dataIndex, machine, disks, ram').replace('  disks=[root,disk];','''  const swap = mode==='boot';
  if(swap)machine.addPageDisk();
  disks=swap?[null,root,disk]:[root,disk];
  dataIndex=disks.length-1;''').replace('  disks.forEach((f,i)=>{','  disks.forEach((f,i)=>{\n    if(!f)return;').replace('maxBlocks:i?512:128,readOnly:i===0','maxBlocks:i===dataIndex?512:128,readOnly:i!==dataIndex').replace('machine.setDiskLimit(1,','machine.setDiskLimit(dataIndex,').replace('machine.diskStats(1)','machine.diskStats(dataIndex)').replace('    machine.setSpeed(32);', '''    guest('if [ "$(cat /sys/block/vdc/serial)" = vetro-disk0 ]; then mkswap /dev/vdc && swapon /dev/vdc; fi');
    machine.setSpeed(32);''')
p.write_text(s)
