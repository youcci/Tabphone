// SPDX-License-Identifier: AGPL-3.0-only
// Playwright only. Record aggregate timing at the actual transfer of each
// guest frame. No pixels, surface IDs, app contents or cursor positions
// are retained. The independent screenshots still verify launch and return.
export function installTimeline(){
  const time=()=>performance.timeOrigin+performance.now();
  const data=window.labTimeline={frames:[],input:[],actions:[],origin:performance.timeOrigin};
  const green=(r,g,b)=>g>145&&g>r+55&&g>b+35;
  const blue=(r,g,b)=>b>175&&b>r+65&&b>g+18;
  const white=(r,g,b)=>Math.min(r,g,b)>210;
  const red=(r,g,b)=>r>190&&r>g+45&&r>b+30;
  const orange=(r,g,b)=>r>205&&g>90&&g<193&&b<95;
  const black=(r,g,b)=>Math.max(r,g,b)<15;
  const patches=[[44,211,green,160],[111,211,white,200],[44,282,blue,150],[172,282,white,300],
    [172,352,blue,150],[233,352,red,260],[44,562,green,170],[109,562,blue,130],
    [172,562,green,190],[236,562,white,200]];
  const stopwatch=[[169,561,orange,65],[239,309,(r,g,b)=>g>38&&g>r+20&&g>b+10,700],
    [87,138,white,30],[200,137,white,30],[144,442,black,950]];
  const clock=[[54,561,orange,40],[48,90,white,60],[204,146,white,40],[144,442,black,950]];
  function tags({w,h,stride,format,pixels}){
    if(format!=='bgra8unorm'&&format!==undefined)return 0;
    const bytes=new Uint8Array(pixels),pitch=stride||w*4,redIndex=format?2:0;
    const patch=([x,y,test,min])=>{
      let n=0;
      for(let j=y-16;j<y+16;j++){
        const row=Math.floor((j+.5)*h/606)*pitch;
        for(let i=x-16;i<x+16;i++){
          const p=row+Math.floor((i+.5)*w/280)*4;
          if(test(bytes[p+redIndex],bytes[p+1],bytes[p+2-redIndex])&&++n>min)return true;
        }
      }
      return false;
    };
    return patches.every(patch)?1:stopwatch.every(patch)?2:clock.every(patch)?3:0;
  }
  window.Worker=class extends window.Worker{
    postMessage(data,...args){
      if(window.labTracking&&data?.type==='input'&&data.phase===0&&
        (Number.isInteger(window.labRate)||window.labRate==='display'))
        data={...data,trialHz:window.labRate};
      return super.postMessage(data,...args);
    }
    constructor(...args){
      super(...args);
      this.addEventListener('message',({data:frame})=>{
        if(frame.type==='boot')(data.boots??=[]).push(time()-data.origin);
        if(frame.type==='motion-rate')window.labApplied=frame.hz;
        if(frame.type==='display-stats')(data.scanout??=[]).push({at:frame.at-data.origin,...frame.stats});
        if(frame.type==='panel-timing')data.input.push(frame);
        if(frame.type!=='frame'||!frame.trace)return;
        const received=time();
        const match=tags(frame);
        const moved=window.labMotionSample?.(frame);
        const travel=window.labIconTravel?.(frame,match);
        const done=time();
        data.frames.push({...frame.trace,received,match,moved,travel,done});
      });
    }
  };
  document.addEventListener('pointerdown',e=>{
    if(e.target.id==='screen'||e.target.id==='swipe'){
      data.actions.push({at:time(),control:e.target.id,frame:data.frames.length,packet:data.input.length});
    }
  },true);
}
