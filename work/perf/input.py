from pathlib import Path
f=Path('app/ui.js')
s=f.read_text()
s=s.replace("let mode='boot'",'''// Signal pending input before posting it. A busy multi-core worker can
// then finish its current run and yield immediately to receive the event.
let pendingInput;
function input(event){
  if(pendingInput)Atomics.add(pendingInput,0,1);
  vm.postMessage({type:'input',...event});
}
let mode='boot' ''').replace("let mode='boot' ,","let mode='boot',")
s=s.replace("    vm.postMessage({type:'start',mode,cpus,core,", """    pendingInput=multi?new Int32Array(new SharedArrayBuffer(4)):null;
    vm.postMessage({type:'start',mode,cpus,core,pendingInput,""")
s=s.replace("target.postMessage({type:'input',","input({").replace("vm.postMessage({type:'input',phase,x,y})","input({phase,x,y})")
f.write_text(s)
f=Path('app/worker.mjs')
s=f.read_text()
s=s.replace('let interactive=false;','''let interactive=false,pendingInput=null,fastUntil=0;''')
s=s.replace('if (status.readable) panel.feed(socket.recv());','if (status.readable) socket.receiveInto(bytes=>panel.feed(bytes));')
s=s.replace('    const until=performance.now()+64;', '''    // A long cold boot benefits from bigger batches. During interaction
    // poll the virtual panel more often, including between stroke samples.
    const now=performance.now();
    const active=now<fastUntil || events.queue.length>0 || events.partial;
    const until=now+(active?4:panelReady?16:64);
    const budget=active?80000:panelReady?300000:1000000;''').replace('machine.run(1_000_000)','machine.run(budget)').replace("if (result==='Idle') break;", "if (result==='Idle'||(pendingInput&&Atomics.load(pendingInput,0)>0)) break;")
s=s.replace('  compact=!!data.compact;','  pendingInput=data.pendingInput;\n  compact=!!data.compact;')
s=s.replace("  if(data.type==='input' && socket && !paused) {", """  if(data.type==='input') {
    if(pendingInput)Atomics.sub(pendingInput,0,1);
    if(!socket||paused||finished||transitioning)return;
    fastUntil=performance.now()+1200;""").replace('    else events.push(data);','''    else events.push(data);
    // Hand the first packet to the socket before running more guest code.
    try{
      if(connected)events.pump(socket,Number(machine.guestNs)/1e9);
    }catch(error){finish(error);}''')
f.write_text(s)
f=Path('Vetro/web/node/vetro.mjs')
s=f.read_text()
a=s.index('  recv() {')
b=s.index('    if (parts.length === 1)',a)
s=s[:a]+'''  recv() {
    const parts = [];
    let total = 0;
    this.receiveInto((part) => {
      parts.push(part.slice());
      total += part.byteLength;
    });
'''+s[b:]
a=s.index('  /** Closes the JS→guest direction')
s=s[:a]+'''  /** Consume each slice synchronously before the next receive overwrites
   * the Wasm buffer. The panel assembler copies directly into its frame. */
  receiveInto(consume) {
    const x = this.#x;
    for (;;) {
      const n = x.vetro_net_recv(this.#vm, this.id, this.#buf, this.#cap);
      if (!n) return;
      consume(new Uint8Array(x.memory.buffer, this.#buf, n));
    }
  }

'''+s[a:]
f.write_text(s)
