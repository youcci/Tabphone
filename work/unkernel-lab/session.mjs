// SPDX-License-Identifier: GPL-3.0-or-later
import {Panel, inputPacket} from '../app/panel.mjs';
import {stampSwipe,touchPacket,nowMs} from './touch-clock.mjs';
import {inputStream} from './input.mjs';
import {frameMoves} from './move-sampling.mjs';
import {MetalDisplay} from '../app/metal-display.mjs';
import {firstContact,setTouchActive,notifyPanelReady,notifyDisplayFrame} from './modules.mjs';

// The host connection is to the emulated Linux loopback via kwbox + vsock.
// Display-sized Metal presents travel directly to the browser. The panel
// connection also carries early software frames, power state, and HID input.
export async function connect(vm, gpu, emit, onInput, sync=null) {
  const socket=await vm.connect(27042);
  const writer=socket.writable.getWriter();
  const width=LAB_REDUCED?780:1170,height=LAB_REDUCED?1688:2532;
  let paced=null;
  function show(frame,transfer) {
    if(frame.type==='frame'){
      // The panel fallback can also forward the last offscreen IOSurface
      // (for example the small Maps preview in a location permission sheet).
      // Only a full phone framebuffer may replace the displayed frame.
      if(frame.w!==width||frame.h!==height)return;
      if(typeof LAB_TOUCH_SCHED!=='undefined'&&LAB_TOUCH_SCHED)notifyDisplayFrame();
      paced?.frame?.();
      if(gpu.display?.offscreen&&!frame.directGpu&&frame.pixels){
        gpu.display.showSoftware(frame);
        frame={type:'frame',command:frame.command,w:frame.w,h:frame.h,directGpu:true};
        transfer=undefined;
      }
      if(LAB_TIMELINE){
        const {submissions,encodeMs,uploadMs,waitMs,writebackMs}=gpu.profile;
        frame.trace={sent:performance.timeOrigin+performance.now(),serial:gpu.link.serial,
          submissions,encodeMs,uploadMs,waitMs,writebackMs};
      }
      postMessage(frame,transfer);
    }
    else emit('power',frame.on);
  }
  const panel=new Panel(show);
  if(!gpu.display){
    gpu.display=new MetalDisplay(width,height,show);
    gpu.display.onPresent=()=>gpu.flushDeferredTransients?.();
    if(gpu._restoredDisplayMeta){
      const m=gpu._restoredDisplayMeta;
      gpu.display.sequence=m.sequence;
      gpu.display.presentedSurfaces=new Set(m.presentedSurfaces);
      gpu.display.multiClientSurfaces=new Set(m.multiClientSurfaces);
      gpu.display.surfaceOwner=new Map(m.surfaceOwner);
      gpu._restoredDisplayMeta=null;
    }
    if(gpu.offscreen){
      gpu.display.attachOffscreen(gpu.gpu,gpu.offscreen,gpu.offscreenPipeline);
      if(gpu.pendingResize)gpu.display.resizeOffscreen(gpu.pendingResize.width,gpu.pendingResize.height);
    }
  }
  // Count completed transport writes separately from posted input. This
  // does not imply that SpringBoard has already processed the gesture.
  const stats={posted:0,sent:0,lastWriteMs:0};
  gpu.inputStats=stats;
  let dragMoves=0;
  const send=async event=>{
    if(LAB_PHASE&&event.phase===0&&firstContact())
      emit('tty','[ARM64] First contact restored normal compilation feedback\n');
    if(typeof LAB_TOUCH_SCHED!=='undefined'&&LAB_TOUCH_SCHED&&event.phase!==undefined){
      if(event.phase===0){dragMoves=0;setTouchActive(true,1500,false);}
      else if(event.phase===1){dragMoves++;setTouchActive(true,1500,dragMoves>=4);}
      else if(event.phase===2||event.phase===3){dragMoves=0;setTouchActive(false,1500);}
    }
    const bytes=LAB_STAMPS?touchPacket(event,sync):inputPacket(event);
    if(event.hostPictures!==undefined)return writer.write(bytes);
    stats.posted++;
    const t=performance.now();
    await writer.write(bytes);
    stats.sent++;
    stats.lastWriteMs=Math.round(performance.now()-t);
    if(LAB_TIMELINE)postMessage({type:'panel-timing',phase:event.phase,
      ...(LAB_STAMPS?{stamped:bytes.length===40&&new DataView(bytes.buffer).getBigUint64(4,true)!==0n,
        ageMs:Number.isFinite(event.at)?performance.timeOrigin+t-event.at:null}:{}),
      began:performance.timeOrigin+t,ended:performance.timeOrigin+performance.now()});
  };
  await send({hostPictures:false});
  const rawPush=inputStream(send,seconds=>new Promise(r=>setTimeout(r,seconds*1000*LAB_INPUT_SCALE)),
    err=>emit('error','Panel input failed: '+err),
    LAB_PACE?()=>performance.now()/(1000*LAB_INPUT_SCALE):null,
    LAB_CATCHUP&&sync?nowMs:null);
  if(typeof LAB_FRAME_PACING!=='undefined'&&LAB_FRAME_PACING)paced=frameMoves(rawPush,{maxSilenceMs:33});
  const push=paced||rawPush;
  if(LAB_STAMPS&&sync){
    const timed=data=>data.swipe?stampSwipe(push,data.at):push(data);
    timed.idle=push.idle;
    onInput(timed);
  }else onInput(push);
  notifyPanelReady();
  emit('panel',true);
  for await (const bytes of socket.readable)panel.feed(bytes);
  throw Error('Panel connection closed');
}
