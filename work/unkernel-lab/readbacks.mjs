// SPDX-License-Identifier: AGPL-3.0-only
// Only exact-size unmapped buffers return here, and every byte is
// overwritten with a validated GPU copy before a buffer can be read.
export class Readbacks{
  free=[];
  bytes=0;
  constructor(profile){this.profile=profile;}
  take(size){
    const i=this.free.findIndex(b=>b.size===size);
    if(i<0)return;
    this.bytes-=size;
    if(this.profile)this.profile.recycledBytes=(this.profile.recycledBytes||0)+size;
    return this.free.splice(i,1)[0];
  }
  release(b){
    if(b.mapState!=='unmapped'||b.size>32<<20){b.destroy();return;}
    while(this.free.length>=8||this.bytes+b.size>48<<20){
      const first=this.free.shift();this.bytes-=first.size;first.destroy();
    }
    this.free.push(b);this.bytes+=b.size;
  }
}
