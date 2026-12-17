from pathlib import Path
p=Path('Vetro/web/node/vetro.mjs')
s=p.read_text()
s="import {blendImport} from './blend.mjs';\n"+s
s=s.replace('{ jitBudget, disks } = {})','{ jitBudget, disks, blendSlot } = {})').replace('      ...pageDisk', '      blend_over: blendImport(() => exports.memory, blendSlot),\n      ...pageDisk')
s=s.replace('async startParallel({ jit = null,','async startParallel({ blendSlots = [], jit = null,').replace('budget, peers: peers[i], lazy','budget, peers: peers[i], blendSlot: blendSlots[i], lazy')
p.write_text(s)
p=Path('Vetro/web/node/core-worker.mjs')
s="import {blendImport} from './blend.mjs';\n"+p.read_text()
s=s.replace('budget, peers = [], lazy','budget, peers = [], blendSlot, lazy').replace('      // The board defers','      blend_over: blendImport(() => memory, blendSlot),\n      // The board defers')
p.write_text(s)
p=Path('app/worker.mjs')
s="import {makeSlot} from '../Vetro/web/node/blend.mjs';\n"+p.read_text()
s=s.replace('let swaps, direct','let blendSlots=[],swaps, direct')
s=s.replace('    await machine.startParallel({jit:', '    await machine.startParallel({blendSlots,jit:')
s=s.replace('  const {exports}=await instantiate(data.wasm,{disks,','  if(cpus>1 && data.compute)blendSlots=Array.from({length:cpus},makeSlot);\n  const {exports}=await instantiate(data.wasm,{disks,blendSlot:blendSlots[0],')
s=s.replace("send({type:'config',cpus,compact});","send({type:'config',cpus,compact,blendSlots});")
p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace("  if(d.type==='config'){","  if(d.type==='config'){\n    if(d.blendSlots?.length)display?.attachBlends(d.blendSlots);")
s=s.replace("{type:'start',mode,cpus,", "{type:'start',mode,compute:!!(navigator.gpu&&Atomics.waitAsync),cpus,")
p.write_text(s)
p=Path('app/display.mjs')
s="import {BlendQueue} from './blend.mjs';\n"+p.read_text()
s=s.replace('  resize() {','''  async attachBlends(slots) {
    await this.ready;
    if(this.closed||!this.ctx)return;
    const c=this.canvas;
    let jobs=0,pixels=0;
    this.blends=new BlendQueue(this.device,slots,n=>{
      c.dataset.blends=++jobs;
      c.dataset.blendedPixels=pixels+=n;
    });
    await this.blends.start();
  }
  resize() {''').replace('  release() {','  release() {\n    this.blends?.close();')
p.write_text(s)
p=Path('make-source.sh')
s=p.read_text().replace('jit-engine,page-disk','jit-engine,blend,page-disk').replace('for src in crates/vetro-wasm/src/page_disk.rs web/node/page-disk.mjs;', 'for src in crates/vetro-wasm/src/page_disk.rs crates/vetro-machine/src/panel.rs web/node/blend.mjs web/node/page-disk.mjs;')
p.write_text(s)
