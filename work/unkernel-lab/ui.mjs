// SPDX-License-Identifier: AGPL-3.0-only
import {eventTime} from './touch-clock.mjs';
import {createFrameTrace,frameSnapshot,frameWriter} from './frame-trace.mjs';
import {Diagnostics} from './diagnostics.mjs';
import {Display} from '../app/display.mjs';
import {runGuest,summary,platformIssue} from './client.mjs';
import {ipaControls} from './ipa-controls.mjs';
import {inspectOpfsCheckpoint,clearOpfsCheckpoint} from './opfs-checkpoint.mjs';
import {inspectOpfsOverlay,clearOpfsOverlay} from './opfs-overlay.mjs';
import {codeToHid,textToHidBatch,pinchGestureBatch,HID_PAGE_KEYBOARD} from './hid-keyboard.mjs';
import {
  ORIENT_PORTRAIT,ORIENT_LANDSCAPE_LEFT,ORIENT_LANDSCAPE_RIGHT,
  mapScreenPoint,rotateWheelDelta,validateLocation,classifyDroppedFile,hasNonAscii,
  createMultiTouchBridge,createGamepadBridge,createMediaBridge,
} from './device-bridges.mjs';
import {createAudioOut} from './vendor/js/web/audio.ts';

const $=id=>document.getElementById(id);
let lastStatusText='',displayVisible=false;
const status=s=>{if(s!==lastStatusText){lastStatusText=s;$('status').textContent=s;}};
const controls=[...document.querySelectorAll('#controls button')];
const deviceButtons=[...document.querySelectorAll('#deviceControls button:not(#resetOverlay), #deviceControls input[type="range"], #deviceControls input[type="number"], #deviceControls input[type="text"], #deviceControls select, #clipAuto')];
const visitor=document.body.hasAttribute('data-visitor');
const defaultGuest=$('guest').value;
const networkHint=$('networkStatus').textContent;
const names=['Image','rootfs.img','data.img'];
let files,controller,send,display,pointer,control,audioOut=null,autoSaveTriggered=false,userStopped=false;
let screenOrient=ORIENT_PORTRAIT,pendingOverlayFlush=null,cacheControl=null;
const heldHidKeys=new Set();
const AUTO_SAVE_KEY='tabphone-v8-auto-save';
const PERSIST_DATA_KEY='tabphone-v9-persist-data';
const INSTANT_BOOT_KEY='tabphone-v10-instant-boot';
const overlayFeatureOn=typeof LAB_OPFS_OVERLAY!=='undefined'&&LAB_OPFS_OVERLAY;
if($('autoSaveSnap')){
  try{$('autoSaveSnap').checked=localStorage.getItem(AUTO_SAVE_KEY)==='1';}catch{}
  $('autoSaveSnap').onchange=()=>{try{localStorage.setItem(AUTO_SAVE_KEY,$('autoSaveSnap').checked?'1':'0');}catch{}};
}
if($('instantBoot')){
  try{$('instantBoot').checked=localStorage.getItem(INSTANT_BOOT_KEY)==='1';}catch{}
  $('instantBoot').onchange=()=>{try{localStorage.setItem(INSTANT_BOOT_KEY,$('instantBoot').checked?'1':'0');}catch{}};
}
if($('persistData')){
  const stored=(()=>{try{return localStorage.getItem(PERSIST_DATA_KEY);}catch{return null;}})();
  $('persistData').checked=overlayFeatureOn&&(stored===null?true:stored==='1');
  if(!overlayFeatureOn){
    $('persistData').disabled=true;
    if($('resetOverlay'))$('resetOverlay').disabled=true;
    if($('overlayStatus'))$('overlayStatus').textContent='Disabled in this build';
  }
  $('persistData').onchange=()=>{try{localStorage.setItem(PERSIST_DATA_KEY,$('persistData').checked?'1':'0');}catch{}};
}
function setPhoneOrientation(orient){
  screenOrient=orient;
  const phone=$('phone');
  if(phone){
    phone.classList.toggle('landscape-l',orient===ORIENT_LANDSCAPE_LEFT);
    phone.classList.toggle('landscape-r',orient===ORIENT_LANDSCAPE_RIGHT);
  }
  for(const b of document.querySelectorAll('#deviceControls button[data-orient]')){
    b.setAttribute('aria-pressed',String(+b.dataset.orient===orient));
  }
}
const gamepadBridge=createGamepadBridge({
  send:()=>send,
  onStatus:({label})=>{if($('gamepadStatus'))$('gamepadStatus').textContent=label;},
});
const mediaBridge=createMediaBridge({
  send:()=>send,
  onMicStatus:s=>{
    if($('micToggle')){
      const on=mediaBridge.isMicActive();
      $('micToggle').setAttribute('aria-pressed',String(on));
      $('micToggle').textContent=on?'Mic: On':'Mic: Off';
    }
    if($('mediaStatus'))$('mediaStatus').textContent='Mic: '+s;
  },
  onCamStatus:s=>{
    if($('camToggle')){
      const on=mediaBridge.isCameraActive();
      $('camToggle').setAttribute('aria-pressed',String(on));
      $('camToggle').textContent=on?'Camera: On':'Camera: Off';
    }
    if($('mediaStatus'))$('mediaStatus').textContent='Camera: '+s;
  },
});
function releaseHeldKeys(){
  if(!heldHidKeys.size)return;
  for(const hid of heldHidKeys)send?.({page:HID_PAGE_KEYBOARD,key:hid,down:false});
  heldHidKeys.clear();
}
const audioEnabled=typeof LAB_AUDIO!=='undefined'&&LAB_AUDIO;
if(audioEnabled&&$('mute')){
  $('mute').hidden=false;
  $('mute').onclick=()=>{
    if(!audioOut)return;
    audioOut.muted=!audioOut.muted;
    $('mute').textContent=audioOut.muted?'Muted':'Sound';
    if(!audioOut.muted)audioOut.resume();
  };
}
const installer=ipaControls($,request=>send?.({ipa:request}));
function enabled(active){
  controls.forEach(b=>b.disabled=!active);
  deviceButtons.forEach(b=>b.disabled=!active);
  if(!active)releaseHeldKeys();
  send=active?orderedInput:null;
  installer.enable(active);
}
$('snapshot').onclick=()=>{
  if(!control||pointer!=null||multiTouch.activeCount()||installer.busy)return;
  const resume=canvas.dataset.checkpoint==='saved';
  enabled(false);
  canvas.dataset.checkpoint=resume?'restoring':'saving';
  status(resume?'Restoring session…':'Saving session…');
  control({checkpoint:resume?'resume':'save'});
};
let canvas=$('screen'),canvasTransferred=false;
let diagnostics=new Diagnostics(),tail='',redraw;
function resetLog(){
  delete canvas.dataset.checkpoint;
  $('snapshot').textContent='Save & pause';
  diagnostics=new Diagnostics();tail=$('log').textContent='';
  $('saveLog').disabled=true;
  for(const key of ['liveGlass','gpuError','frames','power','error','vm'])delete canvas.dataset[key];
}
const log=s=>{
  diagnostics.append(s);
  tail=(tail+s).slice(-20000);
  $('saveLog').disabled=false;
  redraw??=requestAnimationFrame(()=>{
    redraw=null;
    const box=$('log');
    box.textContent=tail;
    if(box.parentElement.open)box.scrollTop=box.scrollHeight;
  });
};
$('saveLog').onclick=()=>{
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([diagnostics.report()],{type:'text/plain'}));
  link.download='tabphone-log.txt';link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
};
function fileStatus(){
  if(controller)return;
  const system=$('mode').value==='boot';
  const need=system?names.slice(1):names;
  const ok=files?.slice(system?1:0).every(Boolean);
  const missing=visitor&&files?need.filter(name=>!files[names.indexOf(name)]):need;
  $('pickarea').querySelector('strong').textContent=system?'Choose or drop the two Carryseed disks':'Choose or drop the three Carryseed files';
  $('names').textContent=ok?'Required files selected':missing.length===1?'Still needed · '+missing[0]:need.join(' · ');
  const issue=platformIssue(system);
  $('start').disabled=!ok||!!issue;
  status(issue||(ok?'Ready':visitor?(missing.length===1?'Select '+missing[0]:'Waiting for both disks'):'Select '+need.join(', ')));
  refreshSavedSession(system,ok&&!issue);
  refreshOverlayStatus();
}
async function refreshOverlayStatus(){
  if(!$('overlayStatus')||!overlayFeatureOn)return;
  const stamp=files?.[1]&&files?.[2]?{
    rootSize:files[1].size,rootMtime:files[1].lastModified||0,
    dataSize:files[2].size,dataMtime:files[2].lastModified||0,
  }:null;
  const info=await inspectOpfsOverlay(stamp);
  if(!info||!info.pageCount){
    $('overlayStatus').textContent='No saved data yet';
    if($('resetOverlay'))$('resetOverlay').disabled=true;
    return;
  }
  const mib=((info.storedBytes||0)/1048576).toFixed(1);
  $('overlayStatus').textContent=stamp&&!info.matchesStamp
    ?'Saved data belongs to different disks'
    :`Saved data: ${mib} MiB (${info.pageCount} pages)`;
  if($('resetOverlay'))$('resetOverlay').disabled=!!controller;
}
if($('resetOverlay'))$('resetOverlay').onclick=async()=>{
  if(controller)return;
  $('resetOverlay').disabled=true;
  await clearOpfsOverlay();
  await refreshOverlayStatus();
  status('Saved persistent app data cleared');
};
async function refreshSavedSession(system,ready){
  const box=$('savedSession');
  if(!box)return;
  if(controller||!system||typeof LAB_OPFS_CKPT==='undefined'||!LAB_OPFS_CKPT){
    box.hidden=true;
    return;
  }
  const stamp=files?.[1]&&files?.[2]?{
    rootSize:files[1].size,rootMtime:files[1].lastModified||0,
    dataSize:files[2].size,dataMtime:files[2].lastModified||0,
  }:null;
  const info=await inspectOpfsCheckpoint(stamp);
  if(controller||$('mode').value!=='boot'){box.hidden=true;return;}
  if(!info){
    box.hidden=true;
    $('resumeSaved').disabled=true;
    $('clearSaved').disabled=true;
    $('savedInfo').textContent='';
    return;
  }
  box.hidden=false;
  $('clearSaved').disabled=false;
  const canResume=!!(ready&&stamp&&info.matchesStamp);
  $('resumeSaved').disabled=!canResume;
  const mib=Math.max(1,Math.round((info.totalBytes||0)/1048576));
  const detail=info.incremental?' · incremental':'';
  $('savedInfo').textContent=stamp&&!info.matchesStamp
    ?'Saved session belongs to different disk images'
    :`Saved session ready (${mib} MiB LZ4${detail} in local browser storage)`;
  if(canResume&&!userStopped&&$('instantBoot')?.checked&&!controller){
    void startSession({resumeSaved:true});
  }
}
if($('clearSaved'))$('clearSaved').onclick=async()=>{
  if(controller)return;
  $('clearSaved').disabled=$('resumeSaved').disabled=true;
  await clearOpfsCheckpoint();
  fileStatus();
  status('Saved browser session cleared');
};
if($('resumeSaved'))$('resumeSaved').onclick=()=>startSession({resumeSaved:true});
function pick(list){
  if(controller)return;
  userStopped=false;
  // The visitor may select one disk at a time. After a complete selection
  // start a fresh pair, so an old disk cannot silently follow a new one.
  const partial=visitor&&files&&!files.slice(1).every(Boolean);
  const chosen=[...list];
  files=names.map((name,i)=>{
    if(visitor&&!i)return;
    const disk=chosen.find(f=>f.name===name);
    if(disk)return !visitor||disk.size>0?disk:undefined;
    if(partial)return files[i];
  });
  fileStatus();
}
$('files').onchange=e=>pick(e.target.files);
$('pickarea').onclick=()=>$('files').click();
document.ondragover=e=>e.preventDefault();
document.ondrop=e=>{
  e.preventDefault();
  const dropped=[...(e.dataTransfer?.files||[])];
  if(!dropped.length)return;
  if(!controller){pick(dropped);return;}
  if(!send)return;
  const f=dropped[0];
  const cls=classifyDroppedFile(f);
  if(cls.kind==='ipa'){
    send({ipa:{file:f}});
  }else if(cls.kind==='photo'||cls.kind==='document'){
    if($('bridgeStatus'))$('bridgeStatus').textContent='Importing '+cls.safeName+'…';
    send({importFile:{file:f,safeName:cls.safeName,kind:cls.kind}});
  }else if($('bridgeStatus')){
    $('bridgeStatus').textContent=cls.reason;
  }
};
$('stop').onclick=async()=>{
  if(!controller)return;
  userStopped=true;
  if(control&&overlayFeatureOn&&$('persistData')?.checked){
    $('stop').disabled=true;
    status('Flushing saved data…');
    await new Promise(resolve=>{
      const timer=setTimeout(()=>{pendingOverlayFlush=null;resolve();},4000);
      pendingOverlayFlush=()=>{clearTimeout(timer);pendingOverlayFlush=null;resolve();};
      try{control({flushOverlay:true});}catch{clearTimeout(timer);pendingOverlayFlush=null;resolve();}
    });
  }
  controller?.abort();
};
$('swipe').onclick=e=>send?.(LAB_STAMPS?{swipe:true,at:eventTime(e)}:{swipe:true});
for(const b of controls)if(b.dataset.key)b.onclick=()=>send?.({key:+b.dataset.key});
for(const b of deviceButtons){
  if(b.dataset.orient)b.onclick=()=>{
    const orient=+b.dataset.orient;
    setPhoneOrientation(orient);
    send?.({sensor:{id:5,x:orient,y:0,z:0}});
  };
}
if($('gpsPreset'))$('gpsPreset').onchange=e=>{
  if(!e.target.value)return;
  const [lat,lon]=e.target.value.split(',');
  if($('gpsLat'))$('gpsLat').value=lat;
  if($('gpsLon'))$('gpsLon').value=lon;
  const name=e.target.selectedOptions?.[0]?.textContent||'';
  const v=validateLocation(lat,lon);
  if(v&&send){
    if($('gpsStatus'))$('gpsStatus').textContent='Setting '+name+'…';
    send({location:{...v,name}});
  }
};
if($('gpsApply'))$('gpsApply').onclick=()=>{
  const v=validateLocation($('gpsLat')?.value,$('gpsLon')?.value);
  if(!v){if($('gpsStatus'))$('gpsStatus').textContent='Enter valid lat (-90..90) and lon (-180..180)';return;}
  if($('gpsStatus'))$('gpsStatus').textContent='Setting location…';
  send?.({location:{...v,name:$('gpsPreset')?.selectedOptions?.[0]?.textContent||''}});
};
if($('clipSend'))$('clipSend').onclick=()=>{
  const text=$('clipInput')?.value;
  if(!text||!send)return;
  if(!hasNonAscii(text)){
    const batch=textToHidBatch(text);
    if(batch.length)send({batch});
  }
  send({clipboard:text});
  if($('bridgeStatus'))$('bridgeStatus').textContent='Sending text to guest…';
};
if($('clipRead'))$('clipRead').onclick=()=>{
  if(!send)return;
  if($('bridgeStatus'))$('bridgeStatus').textContent='Reading guest clipboard…';
  send({readClipboard:true});
};
let clipAutoTimer=0,lastSyncedHostClip='';
function stopClipAuto(){if(clipAutoTimer){clearInterval(clipAutoTimer);clipAutoTimer=0;}}
function pollHostClipboard(){
  if(!$('clipAuto')?.checked||!send||document.hidden)return;
  if(navigator.clipboard?.readText){
    navigator.clipboard.readText().then(txt=>{
      if(txt&&txt!==lastSyncedHostClip&&txt.length<=65536){
        lastSyncedHostClip=txt;
        if($('clipInput'))$('clipInput').value=txt;
        send?.({clipboard:txt});
      }
    }).catch(()=>{});
  }
}
if($('clipAuto'))$('clipAuto').onchange=()=>{
  stopClipAuto();
  if($('clipAuto').checked&&send){
    pollHostClipboard();
    clipAutoTimer=setInterval(pollHostClipboard,4000);
  }
};
window.addEventListener('focus',()=>{if($('clipAuto')?.checked&&send)pollHostClipboard();});
if($('perfHud'))$('perfHud').ontoggle=()=>{
  if(send)send({hud:$('perfHud').open});
};
if($('importBtn')&&$('importFile')){
  $('importBtn').onclick=()=>$('importFile').click();
  $('importFile').onchange=e=>{
    const f=e.target.files?.[0];
    e.target.value='';
    if(!f||!send)return;
    const cls=classifyDroppedFile(f);
    if(cls.kind==='photo'||cls.kind==='document'){
      if($('bridgeStatus'))$('bridgeStatus').textContent='Importing '+cls.safeName+'…';
      send({importFile:{file:f,safeName:cls.safeName,kind:cls.kind}});
    }else if($('bridgeStatus')){
      $('bridgeStatus').textContent=cls.reason;
    }
  };
}
if($('micToggle'))$('micToggle').onclick=()=>void mediaBridge.toggleMic();
if($('camToggle'))$('camToggle').onclick=()=>void mediaBridge.toggleCamera();
if($('zoomIn'))$('zoomIn').onclick=()=>send?.({batch:pinchGestureBatch({cx:0.5,cy:0.5,zoomIn:1})});
if($('zoomOut'))$('zoomOut').onclick=()=>send?.({batch:pinchGestureBatch({cx:0.5,cy:0.5,zoomIn:-1})});
if($('compassHeading'))$('compassHeading').oninput=e=>{
  const deg=+e.target.value;
  if($('compassValue'))$('compassValue').textContent=deg+'°';
  send?.({sensor:{id:6,x:deg,y:5,z:0}});
};
// Sample actual moves, never frame ticks. Keep the last raw delta on each
// axis, including moves that haven't reached the worker yet. One ordered
// pending list also prevents a later finger or key overtaking an earlier move.
function coalesceInput(post){
  const ms=typeof LAB_INPUT_COALESCE_MS!=='undefined'?Number(LAB_INPUT_COALESCE_MS):8;
  const interval=Number.isFinite(ms)&&ms>=0?ms:8;
  const reversal=typeof LAB_REVERSAL_FLUSH==='undefined'||Number(LAB_REVERSAL_FLUSH)===1;
  const phaseSteer=typeof LAB_TOUCH_PHASE_STEER!=='undefined'&&Number(LAB_TOUCH_PHASE_STEER)===1;
  const hz=typeof LAB_REFRESH_HZ!=='undefined'?Number(LAB_REFRESH_HZ):typeof LAB_REFRESH!=='undefined'?Number(LAB_REFRESH):60;
  const period=1000/(Number.isFinite(hz)&&hz>0?hz:60);
  const contacts=new Map(),pending=new Map();
  let timer,due,seq=0,lastBeatMs=-Infinity;
  const emit=ev=>post({...ev,inputSeq:++seq});
  function clear(){
    if(timer!==undefined)clearTimeout(timer);
    timer=undefined;
    pending.clear();
  }
  function flush(){
    if(pending.size){
      const now=performance.now();
      for(const [contact,ev] of pending){
        contact.sent=now;
        emit(ev);
      }
    }
    clear();
  }
  function push(ev){
    const {phase,finger=-1,x,y}=ev;
    if(phase===1&&!window.labTimeline&&(interval||phaseSteer)){
      const contact=contacts.get(finger);
      if(contact){
        const dx=x-contact.x,dy=y-contact.y;
        const turn=reversal&&(dx*contact.dx<0||dy*contact.dy<0);
        contact.x=x;contact.y=y;
        if(dx)contact.dx=dx;
        if(dy)contact.dy=dy;
        const now=performance.now(),next=contact.sent+interval;
        // Never overwrite the turning point, even when its timer ran late.
        if(!turn)pending.delete(contact);
        let target=Math.max(now,next);
        if(phaseSteer&&!turn&&now-lastBeatMs>=0&&now-lastBeatMs<=period*60){
          const place=(target-lastBeatMs)%period;
          if(place>=period*0.1&&place<period*0.6)target=target-place+period*0.6;
        }
        if(!turn&&target>now){
          pending.set(contact,ev);
          if(timer===undefined||target<due){
            if(timer!==undefined)clearTimeout(timer);
            due=target;
            timer=setTimeout(flush,target-now);
          }
          return;
        }
        flush();
        contact.sent=now;
        emit(ev);
        return;
      }
    }
    if(pending.size)flush();
    if(phase===0)contacts.set(finger,{x,y,dx:0,dy:0,sent:-Infinity});
    else if(phase>=2)contacts.delete(finger);
    emit(ev);
  }
  push.flush=flush;
  push.noteBeat=(tsMs=performance.now())=>{if(Number.isFinite(tsMs))lastBeatMs=tsMs;};
  push.reset=()=>{clear();contacts.clear();lastBeatMs=-Infinity;};
  return push;
}
const orderedInput=coalesceInput(ev=>control?.(ev));
function flushPage(){
  orderedInput.flush();
  cacheControl?.({flushOpfs:true});
}
window.addEventListener('pagehide',flushPage);
document.addEventListener('visibilitychange',()=>{if(document.hidden)flushPage();});
const multiTouch=createMultiTouchBridge({
  getFrameRect:()=>$('phone')?.getBoundingClientRect()||canvas.getBoundingClientRect(),
  getOrientation:()=>screenOrient,
  send:()=>send,
  stamp:LAB_STAMPS?eventTime:null,
  coalesceMs:0, // Physical contacts share the same coalescer and sequence.
});
function bindPointer(el){
  let lastWheelPinch=0;
  ['pointerdown','pointermove','pointerup','pointercancel'].forEach((name,phase)=>{
    el.addEventListener(name,e=>{
      if(!send||e.pointerType==='touch')return;
      if(!phase){
        el.focus?.({preventScroll:true});
        if(pointer==null){pointer=e.pointerId;el.setPointerCapture(pointer);}
      }
      if(e.pointerId!==pointer)return;
      const r=($('phone')||el).getBoundingClientRect();
      const pt=mapScreenPoint((e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height,screenOrient);
      send({phase,...(LAB_STAMPS?{at:eventTime(e)}:{}),x:pt.x,y:pt.y});
      if(phase>=2)pointer=null;
    });
  });
  // Native multi-touch forwarding (up to 5 simultaneous IDTC fingers on touchscreens).
  el.addEventListener('touchstart',e=>{if(!send)return;e.preventDefault();el.focus?.({preventScroll:true});multiTouch.onTouchStart(e);},{passive:false});
  el.addEventListener('touchmove',e=>{if(!send)return;e.preventDefault();multiTouch.onTouchMove(e);},{passive:false});
  el.addEventListener('touchend',e=>{if(!send)return;e.preventDefault();multiTouch.onTouchEnd(e);},{passive:false});
  el.addEventListener('touchcancel',e=>{if(!send)return;e.preventDefault();multiTouch.onTouchCancel(e);},{passive:false});
  el.addEventListener('wheel',e=>{
    if(!send)return;
    e.preventDefault();
    const r=($('phone')||el).getBoundingClientRect();
    const pt=mapScreenPoint((e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height,screenOrient);
    if(e.ctrlKey||e.altKey){
      const now=performance.now();
      if(now-lastWheelPinch<280)return;
      lastWheelPinch=now;
      const zoomIn=e.deltaY<0?1:-1;
      const rotateRad=e.shiftKey?(e.deltaY<0?0.35:-0.35):0;
      send({batch:pinchGestureBatch({cx:pt.x,cy:pt.y,zoomIn,rotateRad})});
    }else{
      const scale=e.deltaMode===1?16:1;
      const rot=rotateWheelDelta(-(e.deltaX*scale)/30,-(e.deltaY*scale)/30,screenOrient);
      send({wheel:rot});
    }
  },{passive:false});
  el.addEventListener('keydown',e=>{
    if(!send)return;
    if(e.key==='Escape'){releaseHeldKeys();el.blur();return;}
    if((e.metaKey||e.ctrlKey)&&e.code==='KeyV')return; // handled by paste event
    const hid=codeToHid(e.code);
    if(!hid)return;
    e.preventDefault();
    if(e.repeat&&heldHidKeys.has(hid))return;
    heldHidKeys.add(hid);
    send({page:HID_PAGE_KEYBOARD,key:hid,down:true});
  });
  el.addEventListener('keyup',e=>{
    if(!send)return;
    const hid=codeToHid(e.code);
    if(!hid||!heldHidKeys.has(hid))return;
    e.preventDefault();
    heldHidKeys.delete(hid);
    send({page:HID_PAGE_KEYBOARD,key:hid,down:false});
  });
  el.addEventListener('paste',e=>{
    if(!send)return;
    const text=e.clipboardData?.getData('text/plain');
    if(!text)return;
    e.preventDefault();
    if(hasNonAscii(text)){
      send({clipboard:text});
      if($('bridgeStatus'))$('bridgeStatus').textContent='Synced Unicode clipboard to guest';
    }
    const batch=textToHidBatch(text);
    if(batch.length)send({batch});
  });
  el.addEventListener('blur',releaseHeldKeys);
}
bindPointer(canvas);
function showTable(results){
  if(visitor)return;
  const labels={shell:'Linux shell',first:'First iOS df',df:'Warm df',vm:'Warm vm_stat',foundation:'Foundation + timers',metal:'Guest Metal test'};
  $('rows').replaceChildren();
  $('metrics').replaceChildren();
  for(const [key,label] of Object.entries(labels)){
    const metric=document.createElement('div');
    metric.className='metric';
    const u=results.unkernel?.[key],v=results.vetro?.[key];
    const relative=u&&v?(u<v?'unkernel ':'Vetro ')+(Math.max(u,v)/Math.min(u,v)).toFixed(2)+'×':'';
    metric.innerHTML='<div class="row"><b>'+label+'</b><small class="end">'+relative+'</small></div>';
    $('metrics').append(metric);
    const row=$('rows').insertRow();
    row.insertCell().textContent=label;
    for(const name of ['unkernel','vetro']){
      const value=results[name]?.[key];
      const track=document.createElement('div');
      track.className='track';
      const bar=track.appendChild(document.createElement('div'));
      bar.style.width=(u&&v?100*value/Math.max(u,v):0)+'%';
      metric.append(track);
      row.insertCell().textContent=value===undefined?'—':value.toFixed(1)+' ms';
    }
  }
}
$('mode').onchange=()=>{
  const compare=$('mode').value==='compare';
  $('publicAccess').hidden=compare;
  $('installer').hidden=compare;
  if($('deviceControls'))$('deviceControls').hidden=compare;
  if($('perfHud'))$('perfHud').hidden=compare;
  document.body.classList.toggle('compare',compare);
  $('bench').hidden=!compare;
  if(!controller){
    $('empty').textContent='Display off';
    fileStatus();
  }
  if(compare&&!$('rows').children.length)showTable({});
  $('hint').textContent=compare?'Both guests run the same iOS tools and Metal test. Keep this tab in the foreground.':
    LAB_DIAGNOSTIC?'One guest second takes eight real seconds. Allow several minutes for startup. When the wallpaper appears, click Swipe up once and wait.':
    LAB_FAST?'Allow several minutes for startup. When the date and flashlight appear, click Swipe up once. The wallpaper may take longer to load.':
    'The display may sleep during startup. Press Power and swipe up on the Lock Screen.';
};
$('mode').onchange();
$('guest').onchange=()=>{
  showTable({});
  resetLog();$('probe').textContent=$('time').textContent='';
  $('mode').onchange();
};
$('start').onclick=()=>startSession({resumeSaved:false});
async function startSession({resumeSaved=false}={}){
  if(controller)return;
  const system=$('mode').value==='boot';
  const publicData=system&&$('publicData').checked;
  $('publicData').disabled=true;
  let replies=0;
  if(publicData)$('networkStatus').textContent=LAB_RELAY?'Internet enabled. Waiting for guest traffic.':
    'Public data enabled for moschee.io in this session. Sign-in is unavailable.';
  const results={},start=performance.now();
  const clock=setInterval(()=>$('time').textContent=((performance.now()-start)/1000).toFixed(1)+' s',200);
  $('mode').onchange();
  controller=new AbortController();
  installer.reset();
  if($('savedSession'))$('savedSession').hidden=true;
  $('start').disabled=$('mode').disabled=$('guest').disabled=$('pickarea').disabled=true;
  $('stop').disabled=false;
  resetLog();$('probe').textContent='';
  const alternate=$('guest').value!==defaultGuest;
  log('Guest kernel · '+$('guest').selectedOptions[0].textContent+(resumeSaved?' (resuming saved browser session)':'')+'\n');
  $('empty').hidden=false;
  $('empty').textContent=resumeSaved?'Restoring saved session…':system?'Starting unkernel…':'Running without display';
  canvas.style.visibility='hidden';
  let reference,afterBoot=false,frames=0;
  showTable(results);
  try{
    const enforceFullVm=window.LAB_ENFORCE_FULL_VM==='1'||window.LAB_ADAPTIVE_HOST==='0';
    const frameTrace=system&&window.LAB_FRAME_TRACE==='1'?createFrameTrace():null;
    const traceFrame=frameTrace&&frameWriter(frameTrace);
    if(frameTrace)window.__tabphoneFrameTrace=()=>frameSnapshot(frameTrace);
    else delete window.__tabphoneFrameTrace;
    const useOffscreen=!!(system&&typeof LAB_GPU_RESIDENT!=='undefined'&&LAB_GPU_RESIDENT&&
      !window.labTimeline&&typeof canvas.transferControlToOffscreen==='function');
    if(system){
      if(useOffscreen){
        const adapter=await navigator.gpu?.requestAdapter();
        if(!adapter||adapter.info?.isFallbackAdapter)throw Error('The system display needs hardware WebGPU');
        canvas.dataset.backend='webgpu';
      }else{
        display??=new Display(canvas,name=>{canvas.dataset.backend=name;},false);
        await display.ready;
        if(!display.ctx)throw Error('The system display needs hardware WebGPU');
      }
    }
    const createOffscreen=useOffscreen?worker=>{
      if(canvasTransferred){
        const fresh=document.createElement('canvas');
        fresh.id='screen';
        fresh.tabIndex=0;
        fresh.setAttribute('aria-label','iOS screen (click to type, Escape to release keyboard)');
        fresh.className=canvas.className;
        fresh.style.visibility=canvas.style.visibility;
        for(const [k,v] of Object.entries(canvas.dataset))fresh.dataset[k]=v;
        canvas.replaceWith(fresh);
        canvas=fresh;
        bindPointer(canvas);
      }
      const phoneW=LAB_REDUCED?780:1170,phoneH=LAB_REDUCED?1688:2532;
      const computeSize=()=>{
        const r=canvas.getBoundingClientRect();
        if(!r.width||!r.height)return {width:phoneW,height:phoneH};
        const scale=devicePixelRatio*Math.min(r.width/phoneW,r.height/phoneH);
        return {width:Math.max(1,Math.round(phoneW*scale)),height:Math.max(1,Math.round(phoneH*scale))};
      };
      const init=computeSize();
      canvas.width=init.width;
      canvas.height=init.height;
      const offscreen=canvas.transferControlToOffscreen();
      canvasTransferred=true;
      const ro=new ResizeObserver(()=>{
        const sz=computeSize();
        worker.postMessage({type:'resize',width:sz.width,height:sz.height});
      });
      return {offscreen,observe:()=>ro.observe(canvas),cleanup:()=>ro.disconnect()};
    }:undefined;
    if(system&&audioEnabled){
      audioOut=createAudioOut({log:s=>log('\n'+s+'\n')});
      if($('mute'))$('mute').textContent='Sound';
    }
    for(const backend of system?['unkernel']:['unkernel','vetro']){
      status(resumeSaved?'Restoring saved session…':'Starting '+backend);
      if(resumeSaved)canvas.dataset.checkpoint='restoring';
      const persistData=!!(overlayFeatureOn&&$('persistData')?.checked);
      if($('persistData'))$('persistData').disabled=true;
      if($('resetOverlay'))$('resetOverlay').disabled=true;
      const run=await runGuest(files,{backend,system,alternate,publicData,rounds:system?1:6,createOffscreen,resumeSaved,persistData,
        benchTimeline:!!window.labTimeline,enforceFullVm,frameTrace,
        directPresentFast:window.LAB_DIRECT_PRESENT_FAST,instantReenter:window.LAB_INSTANT_REENTER,
        metalTiming:window.LAB_METAL_TIMING,batchFences:window.LAB_METAL_BATCH_FENCES,
        fastShadow:window.LAB_METAL_FAST_SHADOW,tfBeforeInstall:window.LAB_TF_BEFORE_INSTALL,
        opfsJitProfile:window.LAB_OPFS_JIT_PROFILE,overdrawCull:window.LAB_METAL_OVERDRAW_CULL,
        seedMigrate:window.LAB_JIT_SEED_MIGRATE},(d,input)=>{
        const {type,value}=d;
        if(type==='start'&&system)cacheControl=input;
        if(type==='vm'){canvas.dataset.vm=JSON.stringify(value);return;}
        if(type==='overlay-flushed'){if(pendingOverlayFlush)pendingOverlayFlush();return;}
        if(type==='overlay'){
          if($('overlayStatus'))$('overlayStatus').textContent=`Saved data: ${((value.storedBytes||0)/1048576).toFixed(1)} MiB (${value.pages} pages)`;
          return;
        }
        if(type==='bridge'){
          if(value.kind==='gps'&&$('gpsStatus'))$('gpsStatus').textContent=(value.ok?'GPS: ':'')+value.detail;
          else if(value.kind==='clipboard-read'){
            if(value.ok&&value.text&&$('clipInput'))$('clipInput').value=value.text;
            if(value.ok&&value.text)void navigator.clipboard?.writeText?.(value.text).catch(()=>{});
            if($('bridgeStatus'))$('bridgeStatus').textContent=value.detail;
          }else if($('bridgeStatus'))$('bridgeStatus').textContent=value.detail;
          return;
        }
        if(type==='hud'){
          if($('hudFps'))$('hudFps').textContent=`${value.fps} fps (${value.frames} frames)`;
          if($('hudGpu'))$('hudGpu').textContent=`${value.avgFrameMs} ms / ${value.avgUploadMs} ms`;
          if($('hudJit'))$('hudJit').textContent=`${value.jitCompiled} (${value.jitLive} live)`;
          if($('hudJitCache'))$('hudJitCache').textContent=`${value.jitCompileMs} ms · ${value.jitPrewarmed} cached`;
          if($('hudDirect'))$('hudDirect').textContent=`${value.directZeroCopyPct}% (${value.directReadMiB} MiB)`;
          if($('hudOverlay'))$('hudOverlay').textContent=`${value.overlayMiB} MiB · ${value.overlayDeduped} dedup`;
          if($('hudCaches'))$('hudCaches').textContent=`${value.shaderHits}/${value.shaderReq} · ${value.pipeHits}/${value.pipeReq}`;
          if($('hudHealth'))$('hudHealth').textContent=value.deviceLost?`Lost (${value.deviceLost})`:`${value.maxStorageBufs} sbuf · ${value.gpuFeatures} feat`;
          if($('hudZram'))$('hudZram').textContent=`${value.zramActive?'zram 1.5G':'no zram'} · ${value.bootBlobPreloaded||0} blks`;
          return;
        }
        if(type==='audio-state'){audioOut?.onState(d.state,d.event);return;}
        if(type==='audio-chunk'){audioOut?.onChunk({frames:d.frames,format:d.format,data:d.data});return;}
        if(type==='network'){
          if(LAB_RELAY){
            const {state,tcp,udp,received,failed}=value;
            $('networkStatus').textContent=`Relay ${state} · ${tcp} TCP · ${udp} UDP · ${Math.ceil(received/1024)} KiB received · ${failed} failed`;
            return;
          }
          const ok=value>=200&&value<300;
          if(ok)replies++;
          const result=value?'HTTP '+value:'Request failed. Check connectivity and cross-origin access.';
          $('networkStatus').textContent='moschee.io · '+replies+' successful '+(replies===1?'request':'requests')+' · '+result;
          log('\n[Network] moschee.io public API · '+result+'\n');
          return;
        }
        if(type==='ipa'){installer.update(value);return;}
        if(LAB_RECOVER&&type==='retry'){
          cacheControl=null;
          reference=undefined;
          afterBoot=false;
          $('probe').textContent='';
          delete canvas.dataset.liveGlass;
          status('Retrying startup');
          $('empty').textContent='Starting a fresh session…';
          $('hint').textContent='The display service stalled. Retrying once with the same local disks.';
          log('\n[Startup] Retrying once before the guest display connected.\n');
        }
        if(type==='sample'){
          log('\n'+backend+' · '+value.label+' · '+value.ms.toFixed(1)+' ms\n');
          if(value.label==='foundation'){
            const {startupMs,dispatchWaitMs,timerMs}=value.detail;
            log('First dispatch '+startupMs.toFixed(1)+' ms · delayed callback +'+dispatchWaitMs.toFixed(1)+' ms · timer report +'+timerMs.toFixed(1)+' ms\n');
          }
          if(value.label==='metal'){
            const pixels=value.detail.readbacks.join();
            if(reference&&pixels!==reference)throw Error('Pixel mismatch between backends');
            $('probe').textContent=reference?'18 matching glass readbacks on both engines':
              '18 QuartzCore glass checks passed on '+backend;
            reference=pixels;
          }
        }
        if(type==='tty')log(value);
        if(type==='stats')log('\n[VM] '+value.time+'s · '+value.cores+' CPUs · JIT '+value.compiled+' compiled, '+value.live+' live, '+value.failed+' failed · '+value.read+' MiB read · '+value.dirty+' MiB overlay'+
          '\n[Panel] '+value.sent+'/'+value.posted+' input packets sent · '+value.relay+' Metal packets · '+value.updates+' presents\n');
        if(type==='boot'){status('Starting iOS');afterBoot=true;$('empty').textContent='Starting iOS…';}
        if(type==='panel'||type==='refused'){
          if(LAB_RECOVER&&$('hint').textContent.startsWith('The display service stalled.'))
            $('hint').textContent='Connected after a fresh start. Swipe up once when the date and flashlight appear.';
          const resumed=canvas.dataset.checkpoint==='restoring';
          control=input;enabled(true);
          if($('perfHud')?.open)control({hud:true});
          $('snapshot').textContent='Save & pause';
          canvas.dataset.checkpoint='running';
          status(resumed?'Session resumed':'Panel connected');
          if(type==='refused'){
            log('\n[Snapshot] '+value+'\n');
            status('Save failed · '+value.slice(0,100));
          }
        }
        if(type==='saved'){
          canvas.dataset.checkpoint='saved';
          const persisted=typeof value==='object'&&!!value.persisted;
          canvas.dataset.opfsPersisted=persisted?'1':'0';
          $('snapshot').textContent='Resume';
          $('snapshot').disabled=false;
          status(persisted
            ?`Paused · saved in browser (${Math.max(1,Math.round((value.opfsBytes||0)/1048576))} MiB)`
            :'Paused · saved in this tab only');
        }
        if(type==='gpu'){
          log('[GPU] '+value+'\n');
          if(/Rejected Metal buffer|Rejected GPU call|pipeline rejected|Metal link failed/i.test(value)){
            canvas.dataset.gpuError=value;
          }
          if(afterBoot&&value.startsWith('QuartzCore glass executed:')){
            $('probe').textContent=value;
            canvas.dataset.liveGlass=value;
            if(!autoSaveTriggered&&!resumeSaved&&$('autoSaveSnap')?.checked&&value.includes('glass_foreground_sdf')){
              autoSaveTriggered=true;
              setTimeout(()=>{
                if(control&&canvas.dataset.checkpoint==='running'&&pointer==null&&!installer.busy){
                  $('snapshot').click();
                }
              },6000);
            }
          }
        }
        if(type==='power'){
          canvas.dataset.power=value?'on':'off';
          if(canvas.dataset.checkpoint==='running')
            status(value?'Display awake':'Display asleep · press Power');
        }
        if(type==='frame'){
          orderedInput.noteBeat(performance.now());
          traceFrame?.('frame.receive',d.surface,d.swap,+!!d.directGpu);
          if(!displayVisible){
            displayVisible=true;
            $('empty').hidden=true;
            canvas.style.visibility='visible';
          }
          if(!d.directGpu)display.show(d);
          canvas.dataset.frames=++frames;
          if(canvas.dataset.checkpoint==='running'&&canvas.dataset.power!=='off')
            status('Live display · '+d.w+' × '+d.h);
        }
      },controller.signal);
      results[backend]=summary(run);
      showTable(results);
    }
    status('Comparison complete');
    $('hint').textContent='Both guests completed the same workloads. Times include command startup and console delivery.';
  }catch(e){
    status(controller.signal.aborted?'Stopped':'Run failed');
    if(!controller.signal.aborted){
      canvas.dataset.error=e.message;
      log('\n'+e.message+'\n');
      $('hint').textContent=e.message.split('\n')[0].slice(0,200)+' · Save the local log for details.';
      console.error(e.message);
    }
  }finally{
    clearInterval(clock);
    stopClipAuto();
    if(audioOut){void audioOut.close();audioOut=null;}
    mediaBridge.stopMic();
    mediaBridge.stopCamera();
    multiTouch.reset();
    orderedInput.reset();
    gamepadBridge.releaseAll();
    setPhoneOrientation(ORIENT_PORTRAIT);
    installer.reset();
    autoSaveTriggered=false;
    releaseHeldKeys();
    controls.forEach(b=>b.disabled=true);
    deviceButtons.forEach(b=>b.disabled=true);
    if($('persistData')&&overlayFeatureOn)$('persistData').disabled=false;
    send=control=cacheControl=controller=pointer=null;
    $('stop').disabled=true;
    $('publicData').disabled=false;
    $('networkStatus').textContent=networkHint;
    $('start').disabled=$('mode').disabled=$('guest').disabled=$('pickarea').disabled=false;
    if(system){
      displayVisible=false;
      canvas.style.visibility='hidden';
      $('empty').textContent='Display off';
      $('empty').hidden=false;
    }
    refreshSavedSession(system,!!files?.slice(system?1:0).every(Boolean)&&!platformIssue(system));
    refreshOverlayStatus();
  }
}
