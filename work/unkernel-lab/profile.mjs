// SPDX-License-Identifier: AGPL-3.0-only
import {createKernelOn} from './vendor/js/core/instance.ts';
import {webPlatform} from './vendor/js/web/platform.ts';

export function profiledKernel(opts){
  const platform=webPlatform(new URL('./unkernel',import.meta.url));
  platform.spawnSampler=init=>{
    const sampler=new Worker('./sampler.js',{type:'module'});
    sampler.postMessage(init);
    return {stop(){sampler.terminate();}};
  };
  return createKernelOn(platform,{...opts,profile:LAB_ACTIVITY?{hz:100,insns:0}:{hz:50,insns:5000003}});
}

export async function snapshot(vm){
  const report=await vm.profile();
  if(!report?.timeSampling)throw Error('Missing unkernel sampler');
  const {durationMs,totals,comms,files,pages,sites,rows}=report;
  const tiers={};
  for(const row of rows){
    for(const [key,n] of Object.entries(row.tiers??{}))tiers[key]=(tiers[key]||0)+n;
  }
  const {jit}=vm.stats();
  console.log('LABPROFILE '+JSON.stringify({durationMs,totals,tiers,jit,comms:comms.slice(0,20),
    files:files.slice(0,15),pages:pages.slice(0,12),sites:sites.slice(0,16)}));
}
