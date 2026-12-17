// SPDX-License-Identifier: AGPL-3.0-only
// Anonymous bins for kw_prof's time samples. Do not retain PIDs, addresses,
// coordinates, library names or arbitrary guest process names.
const known=new Set(['SpringBoard','backboardd','MobileTimer','Preferences','metal-link',
  'launchd','audiomxd','chronod','runningboardd','iconservicesage','WindowServer',
  'PosterBoard','CollectionsPost','lsd','notifyd','cfprefsd','logd','kernel_task','locationd']);
let counts={},components=Object.create(null),started;
const now=()=>performance.timeOrigin+performance.now();

export function sample(comm,kind){
  const name=kind==='idle'?'idle':known.has(comm)?comm:'other';
  const tiers=counts[name]??={};
  tiers[kind]=(tiers[kind]||0)+1;
}
export function activityLog(getStats){
  started=now();
  return setInterval(()=>{
    const at=now();
    if(Object.keys(counts).length){
      const current=getStats()?.jit;
      const jit=current&&{compiled:current.compiled,freed:current.freed,failed:current.failed,
        compileMs:Math.round(current.compileMs),gcNudges:current.gcNudges};
      console.log('LABACTIVITY '+JSON.stringify({started,at,counts,jit,components:Object.keys(components).length?components:undefined}));
    }
    counts={};
    components=Object.create(null);
    started=at;
  },50);
}

// Classify only the SDK-reported file-backed instruction range. A private
// build injects an allowlist of locally calculated __TEXT file offsets.
// Keys, addresses and filenames are never included in the sample log.
export function component(index,path,offset){
  if(path==='/tmp/ikernel')return 'Carryseed';
  const suffix=/(?:^|\/)dyld_shared_cache_arm64e(\.\d+)?$/.exec(path);
  if(!suffix)return 'other';
  const ranges=index[suffix[1]??'']??[];
  for(const [first,end,group] of ranges){
    if(offset<first)break;
    if(offset<end)return group;
  }
  return 'other shared code';
}
export function sampleComponent(index,path,offset,kind,comm){
  const name=component(index,path,offset);
  const c=components[name]??={total:0,compiled:0,decoded:0,home:0,display:0,clock:0,icons:0};
  c.total++;
  if(kind==='compiled')c.compiled++;
  if(kind==='decoded')c.decoded++;
  if(comm==='SpringBoard')c.home++;
  if(comm==='backboardd')c.display++;
  if(comm==='MobileTimer')c.clock++;
  if(comm==='iconservicesage')c.icons++;
}
