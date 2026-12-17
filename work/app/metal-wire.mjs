// Decode reims-graphics v3 lifecycle messages and command encoder streams.
// Reject unsupported operations before the encoder is submitted.
export const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
export const u32=(v,p)=>v.getUint32(p,true);
export function u64(v,p){
  const n=Number(v.getBigUint64(p,true));
  if(!Number.isSafeInteger(n))throw Error('64-bit operand overflow');
  return n;
}
export function check(ok,reason){if(!ok)throw Error(reason);}
export function operations(data){
  const v=view(data),ops=[];
  for(let p=0;p<data.length;){
    check(data.length-p>=8&&ops.length<4096,'invalid opcode stream');
    const tag=v.getUint16(p,true),n=u32(v,p+4);
    check(n>=8&&n%8===0&&n<=data.length-p&&!v.getUint16(p+2,true),'invalid op '+tag);
    ops.push([tag,view(data.subarray(p+8,p+n))]);
    p+=n;
  }
  return ops;
}

// Metal residency declarations name resources that an encoder can access
// indirectly. Our allocations stay resident until removal. Validate names
// and kinds in the caller's namespace, including the two different wire
// orders for compute and render. Actual reads/writes happen at binding time.
export function residency(op,v,objects){
  const q=i=>u64(v,i*8),count=q(0);
  const heap=op===4171||op===4172||op===8210;
  const stages=op===4172||op===4174;
  const head=(heap?1:2)+(stages?1:0),stride=heap?1:2;
  check(count<=4096&&v.byteLength===8*(head+count*stride),'residency count');
  if(stages)check(q(head-1)<=3,'residency stages');
  if(!heap)check(q(1)<=7,'resource usage');
  for(let i=0;i<count;i++){
    const at=head+i*stride;
    const id=q(op===8209?at+1:at);
    const kind=heap?'heap':[null,'buffer','texture'][q(op===8209?at:at+1)];
    check(id?kind&&objects.get(id)?.kind===kind:heap||kind===null,'resident resource');
  }
}
