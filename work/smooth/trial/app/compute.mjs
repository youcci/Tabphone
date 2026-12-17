// A separate queue keeps compute readbacks off the display event loop.
// Only the bounded shared work slots cross this boundary.
import {BlendQueue} from './blend.mjs';

let queue,device;
async function setup(){
  try{
    const adapter=await navigator.gpu?.requestAdapter();
    if(!adapter||adapter.info?.isFallbackAdapter)throw Error('No GPU');
    device=await adapter.requestDevice();
    device.lost.then(()=>{queue?.close();postMessage('lost');});
    postMessage('ready');
  }catch{postMessage('unavailable');}
}
onmessage=async({data:slots})=>{
  const counts=new Uint32Array(9);
  let pixels=0,timer;
  const report=()=>{
    postMessage({counts,pixels});
    timer=null;
  };
  queue=new BlendQueue(device,slots,(n,ms,op)=>{
    counts[op]++;
    if(op!==8)pixels+=op===3?n*2:n;
    if(counts[op]===1)postMessage({counts,pixels});
    timer??=setTimeout(report,50);
  });
  await queue.start();
  if(queue.closed)postMessage('lost');
};
setup();
