import {Display} from './display.mjs';
let display;
const $=id=>document.getElementById(id);
if(location.protocol!=='file:'){
  const source=$('source');
  source.removeAttribute('download');
  source.href='#guide';
  source.onclick=e=>{e.preventDefault();$('guide').showModal();};
}
const names=['Image','rootfs.img','data.img'];
const sources=new Map();
const keys=document.querySelectorAll('[data-key]');
const power=document.querySelector('[data-key="48"]');
const modes=[$('os'),$('tools'),$('metal')];
const useGPU=()=>mode==='metal'||(mode==='boot'&&!checkpoint&&$('virtual').checked);
// Signal pending input before posting it. A busy multi-core worker can
// then finish its current run and yield immediately to receive the event.
let pendingInput;
function input(event){
  if(pendingInput)Atomics.add(pendingInput,0,1);
  vm.postMessage({type:'input',...event});
}
let mode='boot', vm=null, paused=false, follow=true, frame=false, phase='', videoOn=true;
let text='', activePointer=null, checkpoint=null, saving=false;
const number=new Intl.NumberFormat('en',{maximumFractionDigits:1});
for (let i=0;i<18;i++) {
  const shape=document.createElementNS('http://www.w3.org/2000/svg','ellipse');
  for(const [key,value] of Object.entries({cx:80,cy:80,rx:38,ry:68,transform:'rotate('+(10*i)+' 80 80)'})) shape.setAttribute(key,value);
  $('rings').appendChild(shape);
}
function formatBytes(n){
  const [scale,unit]=n>=2**30?[2**30,'GiB']:n>=2**20?[2**20,'MiB']:[1024,'KiB'];
  return number.format(n/scale)+' '+unit;
}
function status(label,flag='') {
  $('status').textContent=label;
  $('light').className='dot '+flag;
}
function hint(){
  // A checkpoint already contains a running window server. Keep the
  // user's next cold-boot choice separate from the restored display.
  $('virtual-label').hidden=mode!=='boot'||!!checkpoint||!navigator.gpu;
  $('compact-label').hidden=mode!=='boot'||!!checkpoint;
  $('metal').title=navigator.gpu?'Check the virtual device in a disposable guest':'Hardware WebGPU is required';
  $('cores-label').hidden=mode!=='boot'||!self.crossOriginIsolated;
  $('resumeFile').hidden=!!vm||mode!=='boot';
  $('hint').textContent=mode==='metal'?'Runs a guest Metal app and checks WebGPU output. Your checkpoint stays untouched.':
  useGPU()?'Cold boot with WebGPU. Wake the display and swipe up at the Lock Screen. Saving is disabled.':
  mode==='tools'?'Runs the iOS df and vm_stat executables. Results appear in the console.':
  checkpoint?'Resume '+checkpoint.name+' with its saved display. Only load checkpoints you created.':
  $('compact').checked?'Reduced resolution can make controls too large and crowd the dock. Turn it off for the original iPhone layout.':
  self.crossOriginIsolated?'Cold boot can take hours. Save a checkpoint to resume in seconds.':
  'One core · For parallel execution, open with the Mac launcher.';
}
$('compact').onchange=hint;
$('virtual').onchange=hint;
$('glass').checked=!matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)').matches;
$('glass').onchange=()=>{
  display?.setGlass($('glass').checked);
  if($('glass').checked)display?.loadMetal(sources.get('data.img'),bytes);
  if(display?.ctx)vm?.postMessage({type:'direct',enabled:true,glass:$('glass').checked});
};
function refresh(){
  const ready=sources.size===3;
  $('start').disabled=!ready;
  $('resumeFile').textContent=checkpoint?'Remove checkpoint':'Load checkpoint';
  $('start').lastElementChild.textContent=checkpoint&&mode==='boot'?'Resume':'Start';
  $('compact').disabled=$('cores').disabled=!!checkpoint;
  hint();
  $('files').hidden=ready;
  $('attached').hidden=!ready;
  $('slots').querySelectorAll('div').forEach((el,i)=>{
    const f=sources.get(names[i]);
    el.classList.toggle('ok',!!f);
    el.title=f?formatBytes(f.size):'Choose '+names[i];
  });
  $('attached').firstElementChild.textContent=ready?'3 files · '+formatBytes(sources.get('data.img').size)+' data disk':'';
  status(ready?'Ready to start':sources.size?sources.size+' of 3 files attached':'No disks attached');
  $('choose').textContent=sources.size?'Add remaining files':'Choose files or drop them here';
}
function add(files){
  if(vm)return;
  let found=0;
  for(const file of files) {
    if(file.name.toLowerCase().endsWith('.tps')){checkpoint=file;found++;append('\nCheckpoint   '+file.name+'   '+formatBytes(file.size));continue;}
    if(!names.includes(file.name))continue;
    sources.set(file.name,file); found++;
    append('\n'+file.name+'   '+formatBytes(file.size));
  }
  refresh();
  if(!found) status('Select Image, rootfs.img or data.img','error');
}
$('picker').onchange=e=>{add(e.target.files);e.target.value='';};
$('drop').onclick=()=>$('picker').click();
window.ondragover=e=>{e.preventDefault();if(!vm)$('drop').classList.add('over');};
window.ondragleave=()=>$('drop').classList.remove('over');
window.ondrop=e=>{e.preventDefault();$('drop').classList.remove('over');add(e.dataTransfer.files);};
$('resumeFile').onclick=()=>{if(checkpoint){checkpoint=null;refresh();}else $('picker').click();};
$('change').onclick=()=>{checkpoint=null;sources.clear();refresh();resetScreen();};
$('info').onclick=()=>$('guide').showModal();
$('close').onclick=()=>$('guide').close();
modes.forEach((b,i)=>b.onclick=()=>{
  mode=['boot','tools','metal'][i];modes.forEach(c=>c.setAttribute('aria-pressed',String(c===b)));
  refresh();
});
function append(str) {
  text=(text+str.replaceAll('\r','')).slice(-800000);
  const el=$('log');
  if (el.textContent.length+str.length>120000) el.textContent=text.slice(-100000);
  else el.append(document.createTextNode(str.replaceAll('\r','')));
  if(follow)el.scrollTop=el.scrollHeight;
  $('save').disabled=!text;
}
$('tail').onclick=()=>{
  follow=!follow;$('tail').setAttribute('aria-pressed',String(follow));
  if(follow)$('log').scrollTop=$('log').scrollHeight;
};
$('save').onclick=()=>{
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/plain'}));
  a.download='Tabphone.log';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
};
function controls(){
  const running=!!vm;
  $('pause').hidden=$('stop').hidden=!running;
  $('start').hidden=$('change').hidden=running;
  modes.forEach(b=>b.disabled=running);
  $('virtual').disabled=running;
  $('cores').disabled=running||!!checkpoint;
  $('compact').disabled=running||!!checkpoint;
  $('resumeFile').hidden=running||mode!=='boot';
  $('snapshot').hidden=!running||mode!=='boot'||useGPU();
  if(!running)$('snapshot').textContent='Save checkpoint';
  $('snapshot').disabled=!running||!frame||saving;
  keys.forEach(b=>b.disabled=!running||!frame||paused||saving);
  $('pause').textContent=paused?'Resume':'Pause';
  $('pause').disabled=saving;
  $('expand').disabled=!frame||!$('screen').requestFullscreen;
}
function resetScreen(){
  display?.close();display=null;
  $('glass-label').hidden=true;
  frame=false;videoOn=true;activePointer=null;power.textContent='Power';
  const screen=$('screen');
  device.style.removeProperty('--panel-ratio');
  for(const key of ['backend','w','h','blends','expansions','resamples','packs','masks','matrices','tints','halfSpans','mergeTables','processedPixels','layerFrames','transition','swap','surface'])delete screen.dataset[key];
  $('screen').hidden=true;$('screen').width=1;$('screen').classList.remove('off');
  $('empty').hidden=false;$('emptylabel').textContent='Awaiting boot';
  $('format').textContent='01 / DISPLAY';controls();
}
function updatePhase(label){
  phase=label;
  if(!paused)status(phase,'active');
}
function end(error=null,complete=false){
  if(vm)vm.terminate();
  vm=null; paused=false; saving=false; resetScreen();
  status(error?'Stopped with an error':complete?(mode==='metal'?'Guest Metal verified':'iOS tools completed'):'Machine stopped',error?'error':'');
  if(error)append('\n\n'+error+'\n');
  $('emptylabel').textContent=complete?'Console only':'Machine stopped';
  $('speed').textContent='—';
  $('start').lastElementChild.textContent=checkpoint&&mode==='boot'?'Resume':'Restart';
  $('hint').textContent=error||(complete&&mode==='metal'?'iOS verified 28 command buffers and 18 QuartzCore glass shaders. Choose System boot to start iOS.':
  'Temporary writes discarded. The original files are unchanged.');
}
function layerUpdate(d){
  if(d.values)display?.clearBackdrop();
  display?.layers?.move(d);
  const c=$('screen');
  if(c.dataset.swap&&display?.ctx){
    const stage=c.dataset.transition?'Layers':'SwapEnd';
    $('format').textContent='WebGPU · '+stage+' · '+c.dataset.w+' × '+c.dataset.h;
  }
}
function receive({data:d}){
  if(d.type==='config'){
    if(d.blendSlots?.length)display?.attachBlends(d.blendSlots);
    if(mode==='boot')$('cores').value=String(d.cpus);
    if(mode==='boot'&&!useGPU())$('hint').textContent=d.cpus+' '+(d.cpus===1?'core':'cores')+' · '+(checkpoint?'Resuming from local memory and disk state.':'Cold boot can take hours. Save a checkpoint once the screen appears.');
  } else if(d.type==='saved'){
    saving=false;$('snapshot').textContent='Save checkpoint';$('snapshot').disabled=false;
    controls();
    if(d.error)append('\n'+d.error+'\n');
    else {
      const a=document.createElement('a');
      a.href=URL.createObjectURL(d.blob);a.download='Tabphone.tps';a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),60000);
      append('\n[vm] Private checkpoint prepared · '+formatBytes(d.blob.size)+'\n');
    }
  } else if(d.type==='phase'){
    updatePhase(d.label);$('emptylabel').textContent=mode==='tools'?'Console only':d.label;
  } else if(d.type==='log') {
    append(d.text);
    if(!frame && text.slice(-4096).includes('Early boot complete') && phase==='launchd running'){
      updatePhase('Starting system services');$('emptylabel').textContent='Waiting for display';
    }
    if(!frame && text.slice(-4096).includes('panel link on'))updatePhase('Display service started');
  } else if(d.type==='metrics'){
    $('speed').textContent=d.mips+' MIPS';$('time').textContent=d.seconds.toFixed(1)+' s';
    $('reads').textContent=formatBytes(d.read);$('writes').textContent=formatBytes(d.dirty);
    $('speed').title=d.steps.toLocaleString('en')+' ARM64 instructions executed';
  } else if(d.type==='motion'){
    if(!paused&&videoOn)layerUpdate(d);
  } else if(d.type==='power'){
    if(!d.on){display?.clearBackdrop();layerUpdate({cancel:true});}
    videoOn=d.on;power.textContent=videoOn?'Power':'Wake';$('screen').classList.toggle('off',!videoOn);
    if(frame){
      updatePhase(videoOn?'Display connected':'Display asleep');
      $('hint').textContent=videoOn?'Use Swipe up on the Lock Screen. Gestures can take several minutes.':'Press Wake to turn on the display.';
    }
  } else if(d.type==='frame'){
    const c=$('screen');
    if(!frame){
      frame=true;$('empty').hidden=true;c.hidden=false;
      updatePhase(videoOn?'Display connected':'Display asleep');
      $('hint').textContent=!videoOn?'Press Wake to turn on the display.':
        useGPU()?'Experimental Metal connected. Wait for the Lock Screen, then swipe up.':
        checkpoint&&d.w===640&&d.h===1384?'This checkpoint uses the older narrow display. If icons overlap, stop and remove the checkpoint to start at the original resolution.':
        checkpoint&&d.w===780&&d.h===1688?'This checkpoint uses reduced resolution. To restore normal sizing, stop and remove the checkpoint, then start with reduced resolution off.':
        checkpoint?'Resumed from a private checkpoint. Allow time for iOS to respond before repeating a gesture.':'Use Swipe up on the Lock Screen. Save a checkpoint when you reach Home.';
      controls();
    }
    if(+c.dataset.w!==d.w||+c.dataset.h!==d.h)device.style.setProperty('--panel-ratio',String(d.w/d.h));
    const pixels=display.show(d);
    $('glass-label').title=+c.dataset.metal>0?
      'QuartzCore glass translated to WebGPU · '+c.dataset.metal+' surfaces':
      c.dataset.metalState==='ready'?'QuartzCore loaded · No recognized glass on this frame':
      'WebGPU glass approximation';
    if(d.command==='SwapEnd'&&display.ctx){
      const stage=c.dataset.transition?'Layers':'SwapEnd';
      $('format').textContent='WebGPU · '+stage+' · '+d.w+' × '+d.h;
      c.dataset.swap=d.swap;
      c.dataset.surface=d.surface;
    }else{
      delete c.dataset.swap;
      delete c.dataset.surface;
    }
    if(pixels)vm.postMessage({type:'recycle',pixels},[pixels]);
  } else if(d.type==='end')end(d.error,!d.error);
}
function bytes(id) {
  const data=$(id).textContent;
  if(Uint8Array.fromBase64)return Uint8Array.fromBase64(data);
  const binary=atob(data), out=new Uint8Array(binary.length);
  for(let i=0;i<out.length;i++)out[i]=binary.charCodeAt(i);
  return out;
}
$('start').onclick=()=>{
  if(vm||sources.size!==3)return;
  text='';$('log').textContent='';follow=true;$('tail').setAttribute('aria-pressed','true');
  resetScreen();hint();
  for(const id of ['time','reads','writes','speed'])$(id).textContent='—';
  updatePhase('Starting worker');
  try{
    const url=URL.createObjectURL(new Blob([bytes('worker')],{type:'text/javascript'}));
    vm=new Worker(url); URL.revokeObjectURL(url);
    controls();
    if(mode==='boot')display=new Display($('screen'),(backend,w,h)=>{
      vm?.postMessage({type:'direct',enabled:backend==='WebGPU',glass:!useGPU()&&!!display?.glass&&$('glass').checked});
      $('glass-label').hidden=useGPU()||backend!=='WebGPU'||!display?.glass;
      $('format').textContent=backend+' · '+w+' × '+h;
      const c=$('screen');
      c.dataset.backend=backend;c.dataset.w=w;c.dataset.h=h;
      if(backend==='Canvas'){delete c.dataset.swap;delete c.dataset.surface;}
    },!useGPU()&&$('glass').checked);
    if(!useGPU())display?.loadMetal(sources.get('data.img'),bytes);
    vm.onmessage=receive;
    vm.onerror=e=>end(e.message||'The browser could not start the worker. Use desktop Chrome.');
    const cpus=mode==='boot'&&self.crossOriginIsolated?Number($('cores').value):1;
    const multi=mode==='boot'&&self.crossOriginIsolated&&(cpus>1||!!checkpoint);
    const wasm=bytes(multi?'threads':'wasm');
    const core=multi?bytes('core'):null;
    pendingInput=multi?new Int32Array(new SharedArrayBuffer(4)):null;
    const metal=useGPU()?{archive:bytes('metal-device'),record:bytes('metal-descriptor'),compiler:bytes('metal-wasm')}:{};
    vm.postMessage({type:'start',...metal,mode,profile:location.hash==='#jit-profile',
      compute:!!(navigator.gpu&&Atomics.waitAsync),cpus,core,pendingInput,resume:mode==='boot'?checkpoint:null,compact:$('compact').checked,files:names.map(name=>sources.get(name)),wasm},[wasm.buffer,...Object.values(metal).map(bytes=>bytes.buffer)]);
  }catch(e){end(e.message);}
};
$('snapshot').onclick=()=>{
  if(!vm)return;
  if(activePointer!==null)return;
  display?.clearBackdrop();
  layerUpdate({cancel:true});
  saving=true;controls();$('snapshot').textContent='Saving…';
  vm.postMessage({type:'checkpoint'});
};
$('pause').onclick=()=>{
  paused=!paused;
  if(paused)layerUpdate({cancel:true});
  vm.postMessage({type:'pause',value:paused});
  status(paused?'Paused':phase,paused?'':'active');
  if(paused)$('speed').textContent='—';
  controls();
};
$('stop').onclick=()=>end();
document.addEventListener('visibilitychange',()=>{if(document.hidden)display?.clearBackdrop();});
$('expand').onclick=()=>$('screen').requestFullscreen();
keys.forEach(b=>b.onclick=()=>{
  if(!vm||activePointer!==null)return;
  display?.clearBackdrop();
  const target=vm;
  if(b.dataset.key==='swipe'){
    input({swipe:true});
    return;
  }
  input({key:+b.dataset.key,down:true});
  setTimeout(()=>{if(target===vm)input({key:+b.dataset.key,down:false});},200);
});
const device=$('device');
['pointerdown','pointermove','pointerup','pointercancel'].forEach((name,phase)=>device.addEventListener(name,e=>{
  const canvas=$('screen');
  if(!vm||paused||!frame||saving)return;
  if(!videoOn){if(phase===0)power.click();return;}
  if(phase===0&&activePointer===null&&e.target===canvas){activePointer=e.pointerId;device.setPointerCapture(e.pointerId);}
  if(activePointer!==e.pointerId)return;
  const r=canvas.getBoundingClientRect();
  const {w,h}=canvas.dataset;
  const scale=Math.min(r.width/w,r.height/h);
  const norm=(value,size,extent)=>Math.min(1,Math.max(0,.5+(value-size/2)/(extent*scale)));
  const x=norm(e.clientX-r.left,r.width,w),y=norm(e.clientY-r.top,r.height,h);
  display?.pull(phase,x,y);
  input({phase,x,y});
  if(phase>=2)activePointer=null;
}));
refresh();
