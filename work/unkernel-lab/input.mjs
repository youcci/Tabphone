// SPDX-License-Identifier: GPL-3.0-or-later
import {PanelInput,swipeUp} from '../app/panel.mjs';

// vsock writes are asynchronous. Reuse PanelInput's bounded move queue and
// keep each press/release pair distinct, even if both arrive in one turn.
export function inputStream(send,wait,fail,clock=null,stampClock=null){
  const events=new PanelInput();
  let active=false,failed=false;
  async function drain(){
    active=true;
    try{
      let deadline;
      while(events.queue.length){
        const event=events.queue.shift();
        // The toolbar swipe has a known 8 ms cadence. Account for time
        // already spent writing or waiting, keeping at least 2 ms between
        // writes after a stall. Physical pointers and keys retain their
        // own pacing. The release ends the schedule, even in a queued pair.
        const scheduled=clock&&event.delay!=null&&(event.phase===0||event.phase===1);
        if(!scheduled)deadline=undefined;
        else if(event.phase===0||deadline===undefined)deadline=clock();
        await send(event);
        const gap=event.delay??(event.phase===0 ? .016 : (event.phase===1 && events.queue.length ? .004 : 0));
        if(stampClock&&event.delay!=null&&Number.isFinite(event.at)&&(event.phase===0||event.phase===1)){
          // Carryseed sees the scheduled times in IDTM. Don't let a late
          // timer push every remaining sample back by another full period.
          const left=event.at+gap*1000-stampClock();
          if(left>0)await wait(Math.ceil(left)/1000);
        }else if(scheduled){
          deadline+=gap;
          await wait(Math.max(.002,deadline-clock()));
        }else if(gap)await wait(gap);
      }
    }catch(error){
      failed=true;
      events.clear();
      fail(error);
    }finally{active=false;}
  }
  const push=data=>{
    if(failed)return;
    if(data.swipe)swipeUp(events);
    else if(Array.isArray(data.batch)){
      for(const item of data.batch)events.push(item);
    }else if(data.key&&data.down===undefined){
      events.push({key:data.key,page:data.page??12,down:true,delay:.15});
      events.push({key:data.key,page:data.page??12,down:false});
    }else events.push(data);
    if(!active)void drain();
  };
  push.idle=()=>!active&&!events.queue.length;
  return push;
}
