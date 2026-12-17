from pathlib import Path
p=Path('app/measure.mjs')
s=p.read_text()
a=s.index('    let sentAt;')
b=s.index("      if(data.type==='input')data.at=",a)
s=s[:a]+'''    const stamps=new WeakMap();
    window.delivery=[];
    window.directWrites=0;
    // Register before the app sets onmessage. Associate timestamps by
    // transferred buffer identity so overlapping swaps cannot be mixed up.
    window.Worker=class extends Worker{
      constructor(...args){
        super(...args);
        this.addEventListener('message',({data})=>{
          if(data.command==='SwapEnd')stamps.set(data.pixels,data.sentAt);
        });
      }
    };
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...rest){
'''+s[b:]
s=s.replace("        const half=format==='rgba16float';","""        const half=format==='rgba16float';
        if(half||format==='bgra8unorm')window.directWrites++;""")
s=s.replace('pending={data:half?', 'pending={sent:stamps.get(data),data:half?').replace('const sent=sentAt;', 'const sent=frame.sent;')
s=s.replace("      assert.ok(times.length>=2,'Expected direct frame delivery');","""      assert.ok(times.length>=2,'Expected direct frame delivery');
      assert.equal(times.length,await page.evaluate(()=>window.directWrites),'Missing timestamp for a native swap');""")
p.write_text(s)
