from pathlib import Path
src=Path('Vetro/web/node')
dst=Path('relay/trace')/src
def modify(file,pairs):
 b=(src/file).read_text()
 for f,t in pairs:
  assert b.count(f)==1,f
  b=b.replace(f,t)
 (dst/file).write_text(b)
modify('jit-engine.mjs',[('    this.#vetro = vetroExports;', '''    this.#vetro = vetroExports;
    for(const [operation,field] of [['place','placeUs'],['adopt','adoptedUs'],['share','shareUs']]){
      this.stats[field]=0;
      const original=this[operation].bind(this);
      this[operation]=(...a)=>{const t=performance.now();try{return original(...a)}finally{this.stats[field]+=(performance.now()-t)*1000}}
    }'''),('  shared() {','''  snapshot(i){
    const s=this.stats,v=this.#vetro;
    const mem=new BigUint64Array(v.memory.buffer,v.vetro_observed(),256);
    [s.compileMs*1e3,s.adoptedUs,s.placeUs,s.shareUs,s.bytes,s.adopted,s.modules,s.received].forEach((value,k)=>Atomics.store(mem,64*i+51+k,BigInt(Math.round(value))))
  }
  shared() {''')])
modify('vetro.mjs',[('spawnCore(workerUrl, { module: x.module','spawnCore(workerUrl, { idx:i, module: x.module')])
modify('core-worker.mjs',[('async function run({ module, memory, core,','async function run({ idx, module, memory, core,'),('if (performance.now() - last >= YIELD_MS) {','if (performance.now() - last >= YIELD_MS) { engine.snapshot(idx);')])
text=Path('relay/app.py').read_text().replace("Path('sprint-app')","Path('relay/trace/app')").replace('../stretch/relayprobe.html','../../../stretch/relaystats.html').replace('relay/phase.mjs','relay/stats.mjs').replace('    const c=swaps?.','    swaps.jitEngine.snapshot(0);\n    const c=swaps?.')
exec(text)
