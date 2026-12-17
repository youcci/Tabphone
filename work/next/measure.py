from pathlib import Path
new="""    // Observe the actual frame sent to the active renderer. Never claim
    // a 2D context on a WebGPU canvas. Wait for the GPU queue on that path.
    const proto=CanvasRenderingContext2D.prototype;
    const paint=proto.putImageData;
    proto.putImageData=function(image,...rest){
      paint.call(this,image,...rest);
      if(this.canvas.id==='screen')observe(image,performance.now());
    };
    if(window.GPUQueue){
      const gpu=GPUQueue.prototype;
      const write=gpu.writeTexture,submit=gpu.submit;
      let pending;
      gpu.writeTexture=function(target,data,layout,size){
        write.call(this,target,data,layout,size);
        pending={data:new Uint8Array(data),width:size[0],height:size[1]};
      };
      gpu.submit=function(commands){
        submit.call(this,commands);
        if(!pending)return;
        const frame=pending;
        pending=null;
        const result=classify(frame);
        this.onSubmittedWorkDone().then(()=>record(result,performance.now()));
      };
    }
    function observe(frame,at){record(classify(frame),at);}
    window.framesSeen=[];
    function classify(pixels){
"""
p=Path('app/measure.mjs')
s=p.read_text()
s=s[:s.index('    const ctx=screen')] +new+s[s.index('      let dark='):]
s=s.replace('window.framesSeen.push({at,clock:', 'return {clock:').replace('red/n>.05});\n    };','red/n>.05};\n    }\n    function record(result,at){window.framesSeen.push({at,...result});}')
s=s.replace("screen.addEventListener('pointerdown'","screen.parentElement.addEventListener('pointerdown'").replace('chromiumSandbox:true,executablePath:',"chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',executablePath:")
s=s.replace("  assert.equal(await screen.evaluate(c=>c.width===640&&c.height===1384),true);","""  const panel=await screen.evaluate(c=>({...c.dataset}));
  console.log('Display',panel.backend,panel.w,panel.h);
  if(process.env.WEBGPU==='1')assert.equal(panel.backend,'WebGPU');
  assert.equal(panel.w,'640');
  assert.equal(panel.h,'1384');""")
p.write_text(s)
p=Path('latency.mjs')
s=p.read_text()
s=s[:s.index("   const ctx=c.getContext")] +new.replace('function classify(pixels){','function classify(d){')+s[s.index('let dark='):]
s=s.replace('report.push({at:Date.now(),dark:', 'return {dark:').replace('hash});\n   };','hash};\n    }\n    function record(result,at){window.framesSeen.push({at:Math.round(at+performance.timeOrigin),...result});}').replace("['status','time'","['status','format','time'")
p.write_text(s)
