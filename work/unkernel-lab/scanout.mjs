// SPDX-License-Identifier: AGPL-3.0-only
// Profile only public display transitions. The protocol is left intact,
// including the guest's software read when there is no staged WebGPU copy.
export function observeScanout(display){
  const count={presents:0,clears:0,staged:0,hardware:0,unstaged:0,sameSurface:0,
    panelFrames:0,removed:0,release:0,overwritten:0};
  let last;
  const {present,commit,commitGpu,stageAsync,release}=display;
  display.present=function(id){
    if(!id){count.clears++;last=undefined;return present.call(this,id);}
    count.presents++;
    const hit=present.call(this,id);
    if(hit)count.hardware++;
    else{
      count.unstaged++;
      if(last===id)count.sameSurface++;
    }
    last=id;
    return hit;
  };
  display.commit=function(writes,staged){
    const before=this.frames.size;
    count.staged+=staged.size;
    for(const id of staged.keys())if(this.frames.has(id))count.overwritten++;
    const result=commit.call(this,writes,staged);
    count.removed+=before+staged.size-this.frames.size;
    return result;
  };
  if(commitGpu)display.commitGpu=function(writes,stagedGpu){
    const before=this.gpuFrames.size;
    count.staged+=stagedGpu.size;
    for(const id of stagedGpu.keys())if(this.gpuFrames.has(id))count.overwritten++;
    const result=commitGpu.call(this,writes,stagedGpu);
    count.removed+=before+stagedGpu.size-this.gpuFrames.size;
    return result;
  };
  if(stageAsync)display.stageAsync=function(surface,...rest){
    if(this.pending.has(surface))count.overwritten++;
    count.staged++;
    return stageAsync.call(this,surface,...rest);
  };
  display.release=function(object){
    const before=this.frames.size+(this.pending?.size??0)+(this.gpuFrames?.size??0);
    const result=release.call(this,object);
    const after=this.frames.size+(this.pending?.size??0)+(this.gpuFrames?.size??0);
    count.release+=before-after;
    return result;
  };
  return count;
}

export function watchDisplay(gpu){
  if(gpu.profile.scanout)return;
  const scanout=gpu.profile.scanout=observeScanout(gpu.display);
  // Count display requests even during intervals with no new picture.
  setInterval(()=>postMessage({type:'display-stats',at:performance.timeOrigin+performance.now(),
    stats:scanout}),200);
}
