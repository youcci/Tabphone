p='app/build.mjs'
s=open(p).read().replace("const html=","const {outputFiles:[ui]}=await build({entryPoints:['ui.js'],bundle:true,format:'iife',write:false});\nconst html=").replace("()=>fs.readFileSync('ui.js','utf8')","()=>ui.text")
open(p,'w').write(s)
p='app/panel.mjs'
s=open(p).read().replace('    this.payload = null;','    this.spare = null;\n    this.payload = null;',1).replace('  feed(bytes) {','  recycle(buffer) {\n    this.spare = buffer;\n  }\n  feed(bytes) {').replace('this.payload = new Uint8Array(w*h*4);','this.payload = new Uint8Array(this.spare?.byteLength===w*h*4 ? this.spare : w*h*4);\n        this.spare = null;')
open(p,'w').write(s)
p='app/worker.mjs'
s=open(p).read().replace('  if(data.type===\'start\')', "  if(data.type==='recycle'){panel?.recycle(data.pixels);return;}\n  if(data.type==='start')")
open(p,'w').write(s)
p='app/ui.js'
s=open(p).read().replace("'use strict';","import {Display} from './display.mjs';\nlet display;").replace("  frame=false;videoOn=true;", "  display?.close();display=null;\n  frame=false;videoOn=true;").replace("    if(!frame||c.width!==d.w||c.height!==d.h){","    if(!frame){").replace("      c.width=d.w;c.height=d.h;$('format').textContent=d.w+' × '+d.h;\n","").replace("    c.getContext('2d',{alpha:false}).putImageData(new ImageData(new Uint8ClampedArray(d.pixels),d.w,d.h),0,0);","    const pixels=display.show(d);\n    if(pixels)vm.postMessage({type:'recycle',pixels},[pixels]);").replace("    vm.onmessage=receive;", """    if(mode==='boot')display=new Display($('screen'),(backend,w,h)=>{
      $('format').textContent=backend+' · '+w+' × '+h;
      const c=$('screen');
      c.dataset.backend=backend;c.dataset.w=w;c.dataset.h=h;
    });
    vm.onmessage=receive;""").replace("const canvas=$('screen');","const device=$('device');").replace("=>canvas.addEventListener(name,e=>{","=>device.addEventListener(name,e=>{\n  const canvas=$('screen');").replace("if(phase===0&&activePointer===null){activePointer=e.pointerId;canvas.setPointerCapture(e.pointerId);}","if(phase===0&&activePointer===null&&e.target===canvas){activePointer=e.pointerId;device.setPointerCapture(e.pointerId);}").replace("  const scale=Math.min(r.width/canvas.width,r.height/canvas.height);","  const {w,h}=canvas.dataset;\n  const scale=Math.min(r.width/w,r.height/h);").replace("r.width,canvas.width),y=norm(e.clientY-r.top,r.height,canvas.height)","r.width,w),y=norm(e.clientY-r.top,r.height,h)")
open(p,'w').write(s)
p='app/index.html'
s=open(p).read().replace(' <p>Cold startup',' <p><b>WebGPU</b> scales and displays the phone’s frames when hardware acceleration is available. The display switches to Canvas automatically if the GPU is unavailable.</p>\n <p>Cold startup')
open(p,'w').write(s)
