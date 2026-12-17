from pathlib import Path
src=Path('Vetro/crates/vetro-wasm/src')
p=src/'page_disk.rs'
s=p.read_text().replace('PageDisk(pub u64)','PageDisk(pub u64, pub u32)').replace('fn page_read(at:', 'fn page_read(id: u32, at:').replace('fn page_write(at:', 'fn page_write(id: u32, at:').replace('page_read(start,', 'page_read(self.1, start,').replace('page_write(start,', 'page_write(self.1, start,')
s=s.replace('An optional scratch disk for this single-instance browser build.', 'A worker-owned external block device with a read-only optional base.').replace('Page storage lives in a separate JS map so swap is outside the Wasm heap.', 'The worker saves this state separately alongside the machine snapshot.')
p.write_text(s)
p=src/'lib.rs';s=p.read_text().replace('fn tabphone_swap(vm: *mut Vm) -> i32 {','fn tabphone_disk(vm: *mut Vm, size: u64, id: u32, ro: u32) -> i32 {').replace('if !vm.disks.is_empty() { return -1; }','if size == 0 || !size.is_multiple_of(512) || id > 2 { return -1; }').replace('page_disk::PageDisk(3u64 << 30)), false','page_disk::PageDisk(size, id)), ro != 0');p.write_text(s)
p=Path('Vetro/web/node/vetro.mjs')
s=p.read_text().replace('async function instantiate(wasmBytes, { jitBudget } = {})','async function instantiate(wasmBytes, { jitBudget, disks } = {})').replace('...pageDisk(() => exports.memory),','...pageDisk(() => exports.memory, disks),')
a=s.index('  addPageDisk()');b=s.index('  addDisk(size',a)
s=s[:a]+'''  addPageDisk(size,id,readOnly=false) {
    const n=this.#x.tabphone_disk(this.#vm,BigInt(size),id,readOnly?1:0);
    if(n<0) throw new Error('Cannot create virtual disk.');
    return n;
  }

'''+s[b:]
p.write_text(s)
