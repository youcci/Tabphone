// SPDX-License-Identifier: AGPL-3.0-only
// Only the unkernel kwblk backend accepts asynchronous reads. When a
// response is outstanding, keep the first header read in flight until the
// existing relay posts a reply. All other disk I/O remains synchronous.
export function waitForReply(disk,link){
  const read=disk.read;
  disk.read=(at,views)=>{
    if(at!==(8<<20)||!link.active||link.head[0]||link.replyReady)return read(at,views);
    if(link.controller.profile){
      const p=link.controller.profile;
      p.headerWaits=(p.headerWaits||0)+1;
    }
    return new Promise(resolve=>{
      // Retain the guest's own timeout when a command never replies.
      const timer=setTimeout(()=>link.replyReady?.(),25);
      link.replyReady=()=>{clearTimeout(timer);link.replyReady=null;resolve();};
    }).then(()=>read(at,views));
  };
}

// The request/response round trip is visible at the mailbox boundary.
// Never collect the address, packet body, socket or resource identifier.
export function traceTransfers(link,now=()=>performance.now()){
  const post=link.post;
  const counters=link.controller.profile.transfers={};
  const names={2:'read',3:'write',5:'wake',6:'close',8:'zero',9:'gather',10:'padding'};
  link.post=function(code,data,...args){
    if(code===1)return post.call(this,code,data,...args);
    const bytes=typeof data==='number'?data:data.byteLength;
    const label=(names[code]||'other')+((code===2||code===3)?bytes<=496?'Small':bytes>=1<<20?'Large':'Mid':'');
    const counter=counters[label]??={count:0,ms:0,maxMs:0};
    const at=now();
    const done=post.call(this,code,data,...args);
    done.then(()=>{
      const ms=now()-at;
      counter.count++;counter.ms+=ms;counter.maxMs=Math.max(counter.maxMs,ms);
    },()=>{});
    return done;
  };
}
