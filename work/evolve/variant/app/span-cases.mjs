// Independent guest reference for test workers and the standalone Wasm check.
// Exercise every finite half in every channel before varying both weights.
export function checkHalfSpans(data,submit){
  const bits=new Uint16Array(data.buffer,data.byteOffset,data.byteLength/2);
  const bytes=new Uint8Array(65536);
  const finite=[];
  const repr=new DataView(new ArrayBuffer(4));
  for(let i=0;i<65536;i++){
    const e=(i>>10)&31, f=i&1023;
    if(e===31)continue;
    finite.push(i);
    const v=((i&32768)<<16)|((e?112+e:0)<<23)|(f<<13)|(f<<3)|(f>>7);
    repr.setUint32(0,v);
    bytes[i]=Math.trunc(Math.fround(.5+255*Math.min(1,Math.max(0,repr.getFloat32(0)))));
  }
  const mix=(l,r,t)=>Math.floor(((256-t)*l+t*r+128)/256);
  let total=0;
  for(const n of [...Array(15).fill(4096),2048,1,127,128,129,4095]){
    const want=new Uint8Array(n*4);
    for(let i=0;i<n;i++){
      const index=total+i;
      const x=index<finite.length?0:index&255;
      const y=index<finite.length?0:(index*73+17)&255;
      for(let j=0;j<16;j++)bits[i*18+j]=finite[(index+j*8117)%finite.length];
      bits[i*18+16]=x|(y<<8);
      bits[i*18+17]=0;
      for(let j=0;j<4;j++){
        const a=i*18+[2,1,0,3][j];
        const src=k=>bytes[bits[a+k]];
        want[i*4+j]=mix(mix(src(0),src(8),y),mix(src(4),src(12),y),x);
      }
    }
    if(!submit(n))throw Error('Half span pipeline failed on width '+n);
    for(let i=0;i<want.length;i++)if(data[i]!==want[i])
      throw Error('Half span mismatch at '+[total,n,i,data[i],want[i]].join(','));
    total+=n;
  }
  return total;
}
