// SPDX-License-Identifier: AGPL-3.0-only
import {eventTime} from './touch-clock.mjs';
import {Diagnostics} from './diagnostics.mjs';
import {Display} from '../app/display.mjs';
import {runGuest,summary,platformIssue} from './client.mjs';
import {ipaControls} from './ipa-controls.mjs';

const $=id=>document.getElementById(id);
const status=s=>$('status').textContent=s;
const controls=[...document.querySelectorAll('#controls button')];
const visitor=document.body.hasAttribute('data-visitor');
const defaultGuest=$('guest').value;
const networkHint=$('networkStatus').textContent;
const names=['Image','rootfs.img','data.img'];
let files,controller,send,display,pointer,control;
const installer=ipaControls($,request=>send?.({ipa:request}));
function enabled(active){
  controls.forEach(b=>b.disabled=!active);
  send=active?control:null;
  installer.enable(active);
}
$('snapshot').onclick=()=>{
  if(!control||pointer!=null||installer.busy)return;
  const resume=canvas.dataset.checkpoint==='saved';
  enabled(false);
  canvas.dataset.checkpoint=resume?'restoring':'saving';
  status(resume?'Restoring session…':'Saving session…');
  control({checkpoint:resume?'resume':'save'});
};
const canvas=$('screen');
let diagnostics=new Diagnostics(),tail='',redraw;
function resetLog(){
  delete canvas.dataset.checkpoint;
  $('snapshot').textContent='Save & pause';
  diagnostics=new Diagnostics();tail=$('log').textContent='';
  $('saveLog').disabled=true;
  for(const key of ['liveGlass','gpuError','frames','power','error'])delete canvas.dataset[key];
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
}
function pick(list){
  if(controller)return;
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
  if(!controller)pick(e.dataTransfer.files);
};
$('stop').onclick=()=>controller?.abort();
$('swipe').onclick=e=>send?.(LAB_STAMPS?{swipe:true,at:eventTime(e)}:{swipe:true});
for(const b of controls)if(b.dataset.key)b.onclick=()=>send?.({key:+b.dataset.key});
['pointerdown','pointermove','pointerup','pointercancel'].forEach((name,phase)=>{
  canvas.addEventListener(name,e=>{
    if(!send)return;
    if(!phase&&pointer==null){pointer=e.pointerId;canvas.setPointerCapture(pointer);}
    if(e.pointerId!==pointer)return;
    const r=canvas.getBoundingClientRect();
    const clamp=n=>Math.min(1,Math.max(0,n));
    send({phase,...(LAB_STAMPS?{at:eventTime(e)}:{}),x:clamp((e.clientX-r.left)/r.width),y:clamp((e.clientY-r.top)/r.height)});
    if(phase>=2)pointer=null;
  });
});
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
$('start').onclick=async()=>{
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
  $('start').disabled=$('mode').disabled=$('guest').disabled=$('pickarea').disabled=true;
  $('stop').disabled=false;
  resetLog();$('probe').textContent='';
  const alternate=$('guest').value!==defaultGuest;
  log('Guest kernel · '+$('guest').selectedOptions[0].textContent+'\n');
  $('empty').hidden=false;
  $('empty').textContent=system?'Starting unkernel…':'Running without display';
  canvas.style.visibility='hidden';
  let reference,afterBoot=false,frames=0;
  showTable(results);
  try{
    if(system){
      display??=new Display(canvas,name=>{canvas.dataset.backend=name;},false);
      await display.ready;
      if(!display.ctx)throw Error('The system display needs hardware WebGPU');
    }
    for(const backend of system?['unkernel']:['unkernel','vetro']){
      status('Starting '+backend);
      const run=await runGuest(files,{backend,system,alternate,publicData,rounds:system?1:6},(d,input)=>{
        const {type,value}=d;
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
          $('snapshot').textContent='Resume';
          $('snapshot').disabled=false;
          status('Paused · saved in this tab only');
        }
        if(type==='gpu'){
          log('[GPU] '+value+'\n');
          if(/Rejected Metal buffer|Rejected GPU call|pipeline rejected|Metal link failed/i.test(value)){
            canvas.dataset.gpuError=value;
          }
          if(afterBoot&&value.startsWith('QuartzCore glass executed:')){
            $('probe').textContent=value;
            canvas.dataset.liveGlass=value;
          }
        }
        if(type==='power'){
          canvas.dataset.power=value?'on':'off';
          if(canvas.dataset.checkpoint==='running')
            status(value?'Display awake':'Display asleep · press Power');
        }
        if(type==='frame'){
          $('empty').hidden=true;
          canvas.style.visibility='visible';
          display.show(d);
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
    installer.reset();
    controls.forEach(b=>b.disabled=true);
    send=control=controller=pointer=null;
    $('stop').disabled=true;
    $('publicData').disabled=false;
    $('networkStatus').textContent=networkHint;
    $('start').disabled=$('mode').disabled=$('guest').disabled=$('pickarea').disabled=false;
    if(system){
      canvas.style.visibility='hidden';
      $('empty').textContent='Display off';
      $('empty').hidden=false;

    }
  }
};
