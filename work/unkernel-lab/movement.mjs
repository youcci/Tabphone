// SPDX-License-Identifier: AGPL-3.0-only
// Test-only, injected into the Playwright page. Compare a sparse sample
// of the stock icon rows, excluding animated widgets, the clock and dock.
// No images or pointer positions are sent to the timing log.
export function installIconTravel(){
  // The right column stays on screen over the entire 61% leftward
  // stroke. Search only for horizontal translations of that column.
  // An indistinct template or ambiguous match is an unknown sample.
  let template,frozen=false;
  const cols=12,rows=21,n=cols*rows;
  window.labIconTravel=({pixels,stride,w,h,format},match)=>{
    if(window.labTracking)frozen=true;
    if(!frozen&&match!==1)return;
    if(format!==undefined&&format!=='bgra8unorm')return;
    const bytes=new Uint8Array(pixels),pitch=stride||w*4,red=format?2:0;
    // MetalDisplay.stage copies only the active bytes of the last row.
    // Software and hardware frames can use different amounts of padding.
    if(!(w>=250&&h>=480&&pitch>=4*w&&bytes.length>=pitch*(h-1)+w*4))return;
    if(!frozen){
      const points=new Int32Array(n),rgb=new Uint8Array(n*3);
      let sum=0,squares=0;
      for(let j=0,k=0;j<rows;j++){
        const row=Math.floor(h*(.312+.316*(j+.5)/rows))*pitch;
        for(let i=0;i<cols;i++,k++){
          const p=points[k]=row+4*Math.floor(w*(.654+.238*(i+.5)/cols));
          rgb[k*3]=bytes[p+red];rgb[k*3+1]=bytes[p+1];rgb[k*3+2]=bytes[p+2-red];
          const v=bytes[p+1];sum+=v;squares+=v*v;
        }
      }
      template=squares/n-(sum/n)**2>=625?{points,rgb,w,h,pitch}:null;
      return;
    }
    if(!template||w!==template.w||h!==template.h)return null;
    const {points,rgb}=template;
    if(pitch!==template.pitch){
      for(let k=0;k<n;k++)points[k]+=Math.floor(points[k]/template.pitch)*(pitch-template.pitch);
      template.pitch=pitch;
    }
    // Include a small bounce to the right as a negative distance.
    const loss=new Float32Array(186);
    let best=0;
    for(let d=0;d<loss.length;d++){
      const shift=Math.round((d-25)*w/250)*4;
      let error=0;
      for(let k=0;k<n;k++){
        const p=points[k]-shift;
        error+=Math.abs(bytes[p+red]-rgb[k*3])+Math.abs(bytes[p+1]-rgb[k*3+1])+
          Math.abs(bytes[p+2-red]-rgb[k*3+2]);
      }
      loss[d]=error/(3*n);
      if(loss[d]<loss[best])best=d;
    }
    if(loss[best]>24)return null;
    for(let d=0;d<loss.length;d++)if(Math.abs(d-best)>=8&&loss[d]<loss[best]+7)return null;
    return (best-25)*4; // thousandths of screen width
  };
}

export function installMovement(){
  let last;
  const cols=64,rows=48,points=rows*cols;
  window.labMotionSample=({pixels,stride,w,h})=>{
    if(!window.labTracking){last=undefined;return;}
    const bytes=new Uint8Array(pixels),pitch=stride||w*4;
    const current=new Uint8Array(points*3);
    let at=0,changed=0;
    for(let j=0;j<rows;j++){
      const row=Math.floor(h*(.317+.42*(j+.5)/rows))*pitch;
      for(let i=0;i<cols;i++){
        const p=row+4*Math.floor(w*(.03+.94*(i+.5)/cols));
        current[at]=bytes[p];current[at+1]=bytes[p+1];current[at+2]=bytes[p+2];
        if(last&&Math.max(Math.abs(current[at]-last[at]),Math.abs(current[at+1]-last[at+1]),
          Math.abs(current[at+2]-last[at+2]))>24)changed++;
        at+=3;
      }
    }
    const moved=changed*100>=points;
    if(!last||moved)last=current;
    return moved;
  };
  document.addEventListener('pointerdown',e=>{
    if(window.labTracking&&e.target.id==='screen'){
      last=undefined;
      window.labMotion={start:performance.now(),moves:0};
    }
  },true);
  document.addEventListener('pointermove',()=>{
    if(window.labTracking&&window.labMotion&&!window.labMotion.end)window.labMotion.moves++;
  },true);
  for(const name of ['pointerup','pointercancel'])document.addEventListener(name,()=>{
    if(window.labTracking&&window.labMotion&&!window.labMotion.end){
      window.labMotion.end=performance.now();
      window.labMotion.cancelled=name==='pointercancel';
    }
  },true);
}

export async function continuousDrag(page,box){
  const y=box.y+box.height*.78;
  const move=x=>page.mouse.move(box.x+box.width*x,y);
  await move(.86);
  await page.evaluate(()=>{window.labTracking=true;});
  await page.mouse.down();
  const began=performance.now();
  // Five full leftward and rightward movements, one contact. Follow
  // elapsed time so a delayed input does not lengthen the animation.
  try{
    while(performance.now()-began<9000){
      const offset=(performance.now()-began)%1800;
      const progress=1-Math.abs(1-offset/900);
      await move(.86-.61*progress);
      await page.waitForTimeout(12);
    }
    await move(.86);
  }finally{await page.mouse.up();}
  const event=await page.evaluate(()=>{window.labTracking=false;return window.labMotion;});
  if(!event||event.cancelled||!Number.isFinite(event.end)||event.end-event.start<8900||event.moves<60)
    throw Error('Incomplete horizontal pointer stream');
  return event;
}

export function measureMotion({frames,scanout=[],input=[],origin=0},times){
  const {start,end,moves}=times.motion;
  if(frames.length!==times.framesMs.length||!(end-start>=8900))throw Error('Missing motion interval');
  // The middle eight seconds exclude the press and release transitions.
  const a=start+500,b=a+8000;
  let updates=0,offGrid=0,visible=0,last=a,longest=0;
  const perSecond=Array(8).fill(0);
  for(const [i,t] of times.framesMs.entries()){
    if(t<a||t>=b)continue;
    updates++;
    if(frames[i].match!==1)offGrid++;
    if(frames[i].moved!==true)continue;
    longest=Math.max(longest,t-last);last=t;
    visible++;
    perSecond[Math.floor((t-a)/1000)]++;
  }
  const writes=input.filter(e=>e.phase===1&&e.began-origin>=a&&e.began-origin<b).length;
  // Only count whole sampling intervals, without interpolating the ends.
  const readings=scanout.filter(e=>e.at>=a&&e.at<b);
  let display;
  if(readings.length>=2){
    const first=readings[0],end=readings.at(-1);
    display={measuredMs:Math.round(end.at-first.at),
      longestSampleGapMs:Math.round(Math.max(...readings.slice(1).map((s,i)=>s.at-readings[i].at)))};
    for(const key of ['presents','clears','staged','hardware','unstaged','sameSurface',
      'panelFrames','removed','release','overwritten'])display[key]=end[key]-first[key];
    if('afterMiss' in first){
      let sum=0;
      for(const key of ['afterHardware','afterMiss','afterCommit','unseen']){
        const delta=end[key]-first[key];
        if(!Number.isSafeInteger(delta)||delta<0)throw Error('Invalid surface counters');
        sum+=display[key]=delta;
      }
      if(sum!==display.unstaged)throw Error('Incomplete surface counters');
    }
  }
  return {moves,writes,display,durationMs:Math.round(end-start),windowMs:8000,updates,offGrid,
    changed:visible,perSecond,average:visible/8,largestGapMs:+Math.max(longest,b-last).toFixed(2)};
}
