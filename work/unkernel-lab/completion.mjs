// SPDX-License-Identifier: AGPL-3.0-only
// Only the matching relay understands message 11. One command writes a
// complete group of records, publishes the producer and optionally sends
// one waiting socket its normal response. Larger groups take the old path.
export async function publishCompletion(client,q,events,seq,reply){
  const {complete:at,outSize:size}=q;
  const length=events.reduce((sum,e)=>sum+e.byteLength,0);
  if(!length||length+16>496||at%8)return false;
  if(!Number.isSafeInteger(at)||at<0||!Number.isInteger(size)||size<256||
     size>16<<20||(size&(size-1))||at+256+size>256<<20||
     (seq!==null&&(!Number.isSafeInteger(seq)||seq<0)))throw Error('Invalid Metal completion');
  client.validate(at,256+size);
  // When no guest waiter needs an immediate socket wake and Direct Metal RAM is
  // verified, writing the completion ring directly in SharedArrayBuffer avoids a
  // full guest block-mailbox round-trip on every non-blocking micro-pass.
  const wake=client.waiting.size===1&&!q.pending.length&&length+16+176<=496
    ?client.waiting.values().next().value:0;
  if(!wake&&client.link?.directActive&&client.link?.directVerified)return false;
  if(!Number.isInteger(wake)||wake<0||wake>64)throw Error('Invalid Metal waiter');
  const data=new Uint8Array(16+length+(wake?176:0)),v=new DataView(data.buffer);
  v.setUint32(0,size,true);v.setUint32(4,wake,true);
  v.setBigUint64(8,seq===null?-1n:BigInt(seq),true);
  let pos=16;
  for(const event of events){data.set(event,pos);pos+=event.length;}
  if(wake)data.set(reply(0,[client.wakes+1]).bytes,pos);
  const ack=await client.link.post(11,data,client.id,at);
  if(ack.byteLength!==4)throw Error('Invalid Metal completion reply');
  const status=new DataView(ack.buffer,ack.byteOffset,4).getUint32(0,true);
  if(status===8)return false; // No mapping. The relay has written nothing.
  if(status===4)throw Error('completion ring full');
  if(status!==0&&status!==1&&status!==3)throw Error('Rejected Metal completion');
  if(wake)client.waiting.delete(wake);
  client.wakes++;
  client.publishWakesShm?.();
  const p=client.device.profile;
  if(p){
    p.combinedCompletions=(p.combinedCompletions||0)+1;
    if(wake)p.combinedWakes=(p.combinedWakes||0)+1;
    if(status&1)p.completionWraps=(p.completionWraps||0)+1;
    if(status&2)p.shortPads=(p.shortPads||0)+1;
  }
  return true;
}
