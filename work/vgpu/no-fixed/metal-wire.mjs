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

