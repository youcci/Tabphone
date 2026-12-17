// SPDX-License-Identifier: AGPL-3.0-only
// CLOCK_MONOTONIC in an uninterrupted Linux boot starts with uptime.
// /proc/uptime truncates to 10 ms. Intersect the bounds from short console
// round trips. Pick the latest possible origin to avoid future timestamps.
// Discard this calibration on restore or if the clocks disagree.
import {inputPacket,swipeUp} from '../app/panel.mjs';

export const nowMs=()=>performance.timeOrigin+performance.now();
export function eventTime(e){
  const t=e.timeStamp;
  return Number.isFinite(t)&&t>=0&&t<=performance.now()?performance.timeOrigin+t:nowMs();
}
export async function calibrate(read,clock=nowMs){
  let low=-Infinity,high=Infinity,n=0;
  for(let i=0;i<6;i++){
    const start=clock();
    const line=await read();
    const end=clock();
    const m=/LABUPTIME=(\d+)\.(\d{2})[\r\n]/.exec(line);
    if(!m||end<start||end-start>25)continue;
    const elapsed=Number(m[1])*1000+Number(m[2])*10;
    low=Math.max(low,start-elapsed-10);
    high=Math.min(high,end-elapsed);
    n++;
  }
  return n>=2&&high>=low&&high-low<=16?{epoch:high,uncertainty:high-low}:null;
}

// A physical contact carries its actual browser event time. The toolbar
// creates samples on its defined 8 ms schedule, even if a write runs late.
export function stampSwipe(push,at){
  swipeUp({push(e){
    push({...e,at});
    at+=1000*(e.delay??0);
  }});
}
export function touchPacket(event,sync,sent=nowMs()){
  const body=inputPacket(event);
  if(!sync||event.phase==null||event.key||event.hostPictures!==undefined)return body;
  const age=sent-event.at,elapsed=event.at-sync.epoch;
  // Carryseed keeps the IDTM time until replaced. Always clear stale
  // timestamps explicitly. The guest checks freshness again on arrival.
  const valid=Number.isFinite(elapsed)&&elapsed>0&&age>=0&&age+sync.uncertainty<250;
  const packet=new Uint8Array(40),v=new DataView(packet.buffer);
  v.setUint32(0,0x4d544449,true);
  v.setBigUint64(4,valid?BigInt(Math.floor(elapsed*1e6)):0n,true);
  packet.set(body,20);
  return packet;
}
