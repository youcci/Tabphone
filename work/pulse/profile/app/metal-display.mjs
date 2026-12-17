// kPresent names the IOSurface chosen by the framebuffer driver, not the
// last render target written by any one app. Keep only the two most recent
// complete, display-sized copies, independent of the guest's shared pages.
export class MetalDisplay {
  constructor(w,h,show){
    Object.assign(this,{w,h,show});
    this.frames=new Map();
    this.sequence=0;
  }
  stage(writes,address,bytes,out){
    for(const [surface,{buffer,linear,allocation,width:w,height:h}] of writes){
      const {offset,pitch:stride,scanout:format}=linear;
      if(!format||w!==this.w||h!==this.h||!buffer?.at)continue;
      const row=w*(format==='rgba16float'?8:4);
      const start=buffer.at+offset-address,len=stride*(h-1)+row;
      if(start<0||start+len>bytes.length||len>32<<20)continue;
      if(!out.has(surface)&&out.size===2)out.delete(out.keys().next().value);
      const pixels=bytes.buffer.slice(bytes.byteOffset+start,bytes.byteOffset+start+len);
      out.set(surface,{allocation,buffer,message:{type:'frame',command:'SwapEnd',
        surface,w,h,stride,format,pixels}});
    }
  }
  commit(writes,staged){
    for(const surface of writes.keys()){
      this.frames.delete(surface);
      if(staged.has(surface))this.frames.set(surface,staged.get(surface));
    }
    while(this.frames.size>2)this.frames.delete(this.frames.keys().next().value);
  }
  release(object){
    for(const [id,f] of this.frames)
      if(f.buffer===object||f.allocation===object.allocation)this.frames.delete(id);
  }
  present(surface){
    if(!surface){this.frames.clear();return false;}
    const f=this.frames.get(surface);
    if(!f)return false;
    this.frames.delete(surface);
    f.message.swap=++this.sequence;
    this.show(f.message,[f.message.pixels]);
    return true;
  }
}
