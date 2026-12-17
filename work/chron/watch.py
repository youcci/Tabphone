from pathlib import Path
src=Path('smooth/lab/app')
def patch(f,a,b):
 p=src/f
 s=(Path('app')/f).read_text()
 assert a in s
 p.write_text(s.replace(a,b))
patch('motion.mjs','''    return this.consume(new Float64Array(wasm.memory.buffer,at,count*8));''','''    const raw=new Float64Array(wasm.memory.buffer,at,count*8);
    const rest=[],names=[];
    for(let i=0;i<raw.length;i+=8){
      if(raw[i]<100)rest.push(...raw.subarray(i,i+8));
      if(raw[i]>=100||raw[i+1]===0x55435000)names.push(raw[i]);
    }
    if(names.length)self.tick('events',...new Set(names));
    if(rest.length)return this.consume(Float64Array.from(rest));''')
patch('panel.mjs','this.partial=inputPacket(event);',"""this.partial=inputPacket(event);
      self.tick('socket',event.phase);""")
patch('worker.mjs','const send = (message, transfer=[]) => self.postMessage(message, transfer);',"""let recording=false;
self.tick=(k,...args)=>{
  if(!recording)return;
  console.log('TRACE '+JSON.stringify([performance.timeOrigin+performance.now(),Math.round(Number(machine.guestNs)/1e5)/10,executed(),k,...args]));
};
function send(m,transfer=[]){
 if(m.type==='motion'&&m.values)self.tick('motion',m.expanding?'open':'close');
 if(m.command==='SwapEnd')self.tick('swap');
 self.postMessage(m,transfer);
}
""")
p=src/'worker.mjs'
p.write_text(p.read_text().replace('    fastUntil=performance.now()+1200;',"""    if(data.swipe||data.phase===0){
      recording=true;
      self.tick('start',data.swipe?'home':'clock');
    }
    fastUntil=performance.now()+1200;"""))
s=Path('stretch/qa.mjs').read_text().replace("  page.on('console',msg=>{","  page.on('console',msg=>{\n    if(msg.text().startsWith('TRACE '))console.log(msg.text());")
Path('chron/timing.mjs').write_text(s)
