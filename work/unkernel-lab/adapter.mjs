// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {extendRenderBox} from './renderbox/adapter.mjs';
function withPlanes(source,render){
  if(process.env.LAB_YCBCR!=='1')return source;
  const patch=(key,code)=>{
    if(source.split(key).length!==2)throw Error('Review two-plane texture support');
    source=source.replace(key,()=>code);
  };
  if(render)patch('!t.xr&&t.samples===1','!t.xr&&(!t.ycbcr||t.ycbcr.codes)&&t.samples===1');
  else{
    const make='    if(op>=519&&op<=521||op===535||op===539)return texture(this,id,v,op);';
    const sync='      if(!t.linear)return;';
    patch(make,`    if(op===521&&v.byteLength>=68&&isYCbCrFormat(u32(v,64)))return makeYCbCr(this,id,v);
    if(op===535&&v.byteLength>=32)check(!this.objects.get(u64(v,24))?.ycbcr,'YCbCr view');
${make}`);
    patch(sync,sync+'\n      if(t.ycbcr)return syncYCbCr(this,t,write,get,encoder,scratch,reserve);');
    const completed='      // Count glass only once the submitted draws and shared readbacks finish.';
    patch(completed,"      if(scratch.ycbcr)this.log('WebGPU converted IOSurface YCbCr');\n"+completed);
    source="import {isYCbCrFormat,makeYCbCr,syncYCbCr} from '../unkernel-lab/ycbcr.mjs';\n"+source;
  }
  return source;
}
// Keep the pinned checkout intact. Fail the build on upstream changes.
export const adapter={name:'lab-worker',setup(build){
  if(process.env.LAB_QUICK_RETRY==='1'){
    build.onLoad({filter:/\/unkernel-lab\/startup-retry\.mjs$/},({path})=>{
      const source=readFileSync(path,'utf8');
      const marker="    if(type!=='stats'||!probe||!boot||!early||disabled)return false;";
      if(source.split(marker).length!==2)throw Error('Review startup prerequisites');
      const extra="    if(type==='quiet-start')return probe&&boot&&early&&!disabled&&earlyStatus(anchor,value);\n";
      return {contents:"import {earlyStatus} from './early-retry.mjs';\n"+source.replace(marker,extra+marker),loader:'js'};
    });
    build.onLoad({filter:/\/unkernel-lab\/worker\.mjs$/},({path})=>{
      let source=readFileSync(path,'utf8');
      const entry='async function start({files,backend,binaries,rounds,system,trace,alternate,publicData})';
      const start="    setInterval(()=>console.log('LABMETRICS '+JSON.stringify({";
      const end='relay:queueStats(gpu),input:gpu.inputStats})),2000);';
      if([entry,start,end].some(k=>source.split(k).length!==2))throw Error('Review startup telemetry');
      source=source.replace(entry,entry.replace('alternate','alternate,bootAttempt'))
        .replace(start,'    const quiet=quietStartup();\n    setInterval(()=>{const row={')
        .replace(end,`relay:queueStats(gpu),input:gpu.inputStats};
      console.log('LABMETRICS '+JSON.stringify(row));
      if(bootAttempt===1&&live&&vm&&phase==='running'&&!gpu.display&&quiet(row)){
        const stats=vm.stats();
        emit('quiet-start',{time:Math.round(stats.uptimeMs/1000),read:Math.round(disks.bytesRead/2**20),
          compiled:stats.jit?.compiled,failed:stats.jit?.failed,relay:row.relay.serial,
          posted:gpu.inputStats?.posted??0,sent:gpu.inputStats?.sent??0,updates:gpu.display?.sequence??0});
      }
    },2000);`);
      return {contents:"import {quietStartup} from './early-retry.mjs';\n"+source,loader:'js'};
    });
  }
  if(process.env.LAB_AUDIO==='1'){
    build.onLoad({filter:/\/vendor\/js\/web\/audio\.ts$/},({path})=>{
      let source=readFileSync(path,'utf8');
      const a='const url = URL.createObjectURL(new Blob([AUDIO_WORKLET], { type: "text/javascript" }));';
      const b='URL.revokeObjectURL(url);';
      if(source.split(a).length!==2||source.split(b).length!==2)throw Error('Review audio worklet adapter');
      source=source.replace(a,'const url = new URL("./audio-worklet.js", import.meta.url).href;').replace(b,'');
      return {contents:source,loader:'ts'};
    });
  }
  const ioPool=process.env.LAB_IO_POOL==='1';
  const touchSched=process.env.LAB_TOUCH_SCHED==='1';
  const directRam=process.env.LAB_DIRECT_RAM==='1';
  const dynJit=Number(process.env.LAB_JIT_BOOT_THRESH||0)>0||Number(process.env.LAB_JIT_UI_THRESH||0)>0||Number(process.env.LAB_PAGE_HEAT_THRESH||0)>0||process.env.LAB_JIT_WAKE==='1'||process.env.LAB_EVENT_YIELD==='1';
  const schedEngine=['sched','near-sched','reasons'].includes(process.env.LAB_ENGINE);
  if(schedEngine||ioPool||touchSched||directRam||dynJit){
    build.onLoad({filter:/\/vendor\/js\/core\/kernel\.ts$/},({path})=>{
      let source=readFileSync(path,'utf8');
      const marker='this.bootTime = performance.now();';
      if(source.split(marker).length!==2)throw Error('Review SDK kernel hook');
      let imports='';
      let hook='';
      if(schedEngine){
        imports+='import {watchDispatch} from "../../../schedule.mjs";\n';
        hook+='\n\t\tif(ex.tp_dispatch instanceof WebAssembly.Global)watchDispatch(this,addr("tp_dispatch"));';
      }
      if(ioPool){
        imports+='import {attachIoPoolPoller} from "../../../io-pool.mjs";\n';
        hook+='\n\t\tattachIoPoolPoller(this);';
      }
      if(touchSched||directRam||dynJit){
        const syms=[
          ...(touchSched?['attachYieldWord','attachCpu0YieldWord','attachBgYieldWord']:[]),
          ...(directRam?['attachDirectRamSource']:[]),
          ...(dynJit?['attachJitThresholdWord','attachJitUiThresholdWord','attachJitReadyWord','attachPageHeatWord']:[]),
        ];
        imports+=`import {${syms.join(',')}} from "../../../modules.mjs";\n`;
      }
      if(touchSched){
        hook+='\n\t\tif(ex.tp_yield_us instanceof WebAssembly.Global)attachYieldWord(new Int32Array(this.memory.buffer,addr("tp_yield_us"),1));';
        hook+='\n\t\tif(ex.tp_yield_cpu0_us instanceof WebAssembly.Global)attachCpu0YieldWord(new Int32Array(this.memory.buffer,addr("tp_yield_cpu0_us"),1));';
        hook+='\n\t\tif(ex.tp_yield_bg_us instanceof WebAssembly.Global)attachBgYieldWord(new Int32Array(this.memory.buffer,addr("tp_yield_bg_us"),1));';
      }
      if(dynJit){
        hook+='\n\t\tif(ex.tp_jit_threshold instanceof WebAssembly.Global)attachJitThresholdWord(new Int32Array(this.memory.buffer,addr("tp_jit_threshold"),1));';
        hook+='\n\t\tif(ex.tp_jit_thresh_ui instanceof WebAssembly.Global)attachJitUiThresholdWord(new Int32Array(this.memory.buffer,addr("tp_jit_thresh_ui"),1));';
        hook+='\n\t\tif(ex.tp_jit_ready instanceof WebAssembly.Global)attachJitReadyWord(new Int32Array(this.memory.buffer,addr("tp_jit_ready"),32));';
        hook+='\n\t\tif(ex.tp_page_heat_thresh instanceof WebAssembly.Global)attachPageHeatWord(new Int32Array(this.memory.buffer,addr("tp_page_heat_thresh"),1));';
      }
      if(directRam){
        hook+='\n\t\tattachDirectRamSource(this.memory.buffer,ex.tp_shmem_evict_gen instanceof WebAssembly.Global?new Int32Array(this.memory.buffer,addr("tp_shmem_evict_gen"),1):null,this.memory);';
      }
      return {contents:imports+source.replace(marker,marker+hook),loader:'ts'};
    });
  }
  if(ioPool){
    build.onLoad({filter:/\/vendor\/js\/core\/block\.ts$/},({path})=>{
      let source=readFileSync(path,'utf8');
      const reapMarker='\t\t\twasm_driver_block_reap: () => (h.done.length ? h.done.shift()! : 0n),';
      if(source.split(reapMarker).length!==2)throw Error('Review SDK block reap hook');
      source=source.replace(reapMarker,
        '\t\t\twasm_driver_block_reap: () => { (h as { _drainIo?: () => void })._drainIo?.(); return h.done.length ? h.done.shift()! : 0n; },');
      const marker='\t\tif (!(r instanceof Promise)) return 0;';
      if(source.split(marker).length!==2)throw Error('Review SDK block submit hook');
      const fast=`\t\tif (r && typeof r === "object" && (r as { __ioPending?: boolean }).__ioPending) {
\t\t\tconst tok = r as { complete?: ((s: number, quiet?: boolean) => void) | null; earlyStatus?: number | null };
\t\t\tthis.stats.async++;
\t\t\tthis.inflight++;
\t\t\tconst finish = (status: number, quiet = false) => {
\t\t\t\tthis.inflight--;
\t\t\t\tthis.k.dv().setInt32(p + REQ_STATUS, status, true);
\t\t\t\tthis.done.push(BigInt(p));
\t\t\t\tif (!quiet) this.raise();
\t\t\t};
\t\t\tif (tok.earlyStatus !== null && tok.earlyStatus !== undefined) {
\t\t\t\tfinish(tok.earlyStatus, false);
\t\t\t} else {
\t\t\t\ttok.complete = finish;
\t\t\t}
\t\t\treturn 1;
\t\t}
`;
      return {contents:source.replace(marker,fast+marker),loader:'ts'};
    });
  }
  if(process.env.LAB_GROUP_IO==='1'){
    if(process.env.LAB_PARALLEL_IO!=='1'||process.env.LAB_VISITOR==='1')
      throw Error('LAB_GROUP_IO requires LAB_PARALLEL_IO in the lab');
    build.onLoad({filter:/\/unkernel-lab\/disks\.mjs$/},({path})=>{
      const source=readFileSync(path,'utf8');
      const marker='const file=disks.files[id],sync=device.read;';
      if(source.split(marker).length!==2)throw Error('Review grouped file reader');
      const contents="import {groupedDisk} from './group-reads.mjs';\n"+
        source.replace(marker,'const file=groupedDisk(disks.files[id],b=>disks.read(b),stats),sync=device.read;');
      return {contents,loader:'js'};
    });
  }
  const completions=process.env.LAB_COMPLETIONS==='1';
  if(completions){
    build.onLoad({filter:/\/app\/virtual-metal\.mjs$/},({path})=>{
      const source=readFileSync(path,'utf8');
      const marker='  async complete(q,events,seq){';
      if(source.split(marker).length!==2)throw Error('Review completion writer');
      const contents="import {publishCompletion} from '../unkernel-lab/completion.mjs';\n"+
        source.replace(marker,marker+'\n    if(await publishCompletion(this,q,events,seq,reply))return;');
      return {contents,loader:'js'};
    });
  }
  // Local compiler triage only. Record scalar fixed-function selectors,
  // never library bytes, texture data or argument buffers.
  const rbAir=process.env.LAB_RB_AIR==='1';
  if(rbAir||process.env.LAB_YCBCR==='1'){
    if(rbAir&&(process.env.LAB_RENDERBOX!=='1'||process.env.LAB_MERCURY==='1'))
      throw Error('LAB_RB_AIR needs its matching RenderBox lab compiler');
    build.onLoad({filter:/\/app\/metal-render\.mjs$/},({path})=>{
      const source=withPlanes(readFileSync(path,'utf8'),true);
      return {contents:rbAir?extendRenderBox(source,true):source,loader:'js'};
    });
    build.onLoad({filter:/\/app\/metal-commands\.mjs$/},({path})=>{
      const source=withPlanes(readFileSync(path,'utf8'),false);
      if(!rbAir||source.includes('GPUBufferUsage.STORAGE'))return {contents:source,loader:'js'};
      const marker='GPUBufferUsage.INDEX|GPUBufferUsage.UNIFORM;';
      if(source.split(marker).length!==2)throw Error('Review RenderBox storage access');
      return {contents:source.replace(marker,'GPUBufferUsage.INDEX|GPUBufferUsage.UNIFORM|GPUBufferUsage.STORAGE;'),loader:'js'};
    });
  }
  if(rbAir||process.env.LAB_RB_TRACE==='1'){
    if(process.env.LAB_RENDERBOX!=='1'||process.env.LAB_FIXED_TRACE==='1')
      throw Error('LAB_RB_TRACE needs the separate RenderBox build');
    build.onLoad({filter:/\/app\/metal-pipeline\.mjs$/},({path})=>{
      let source=readFileSync(path,'utf8');
      if(rbAir)source=extendRenderBox(source,false);
      if(process.env.LAB_RB_TRACE!=='1')return {contents:source,loader:'js'};
      const sampler='export function sampler(cmd,id,v,seq){';
      if(source.split(sampler).length!==2)throw Error('Review sampler trace');
      source=source.replace(sampler,sampler+`
  try{
  if(![72,80].includes(v.byteLength)||u32(v,68)&~5||u32(v,52)||v.byteLength===80&&(u32(v,72)||u32(v,76)))
    console.log('RBSAMPLER '+JSON.stringify([v.byteLength,...[24,28,32,36,40,44,48,52,56,68,72,76].map(i=>i+4<=v.byteLength?u32(v,i):null)]));`);
      const sampEnd="  view(reply).setBigUint64(24,BigInt(id),true);\n  return reply;\n}";
      if(source.split(sampEnd).length===2){
        source=source.replace(sampEnd,"  view(reply).setBigUint64(24,BigInt(id),true);\n  return reply;\n  }catch(e){console.log('RBSAMPLER_ERR '+e.message+' '+JSON.stringify([v.byteLength,...[24,28,32,36,40,44,48,52,56,68,72,76].map(i=>i+4<=v.byteLength?u32(v,i):null)]));throw e;}\n}");
      }
      const marker="    const path=vs==='path_blit_vert_lph'&&fs==='attachment_clear_frag_lph';";
      const range="    const vs=str(40),";
      if(source.split(range).length!==2)throw Error('Review RenderBox descriptor trace');
      source=source.replace(range,`    if([40,48].some(i=>u32(v,i)<496||!u32(v,i+4)||u32(v,i+4)>=256||u32(v,i)+u32(v,i+4)>bytes.length)&&
        !(u32(v,44)===17&&!u32(v,52)&&u32(v,40)===496&&str(40)==='path_edges_vertex')){
      const name=i=>{try{return str(i).replace(/[^a-zA-Z0-9._]/g,'?').slice(0,84);}catch{return null;}};
      console.log("RBRANGE "+JSON.stringify({bytes:bytes.length,names:[name(40),name(48)],
        fields:[40,44,48,52,68,76,96,100,104,108,112,128,160,168,200,208,240].map(i=>u32(v,i))}));
    }
`+range);
      if(source.split(marker).length!==2)throw Error('Review RenderBox trace');
      const rejMarker="}catch(e){set(result,68,1);cmd.log('Pipeline rejected: '+label+' ('+e.message.slice(0,110)+')');}";
      if(source.split(rejMarker).length===2){
        source=source.replace(rejMarker,"}catch(e){set(result,68,1);console.log('RBREJECT '+label+' :: '+e.message);cmd.log('Pipeline rejected: '+label+' ('+e.message.slice(0,110)+')');}");
      }
      const log=`
    if(/^(path_|plane_|mesh_|glyph_|gradient_|shape_|custom_effect_|alpha_effect_|primitive_|filter_|accumulator_|mask_)/.test(vs)&&!path){
      const params=where=>{
        const offset=u32(v,where),count=u32(v,where+4);
        if(!count||count>128||offset<496||offset+40*count>v.byteLength)return [];
        return Array.from({length:count},(_,i)=>{
          const at=offset+40*i,type=u32(v,at+4);
          const val=type===53||type===45||type===49?v.getUint8(at+8):
            type===41||type===37?v.getUint16(at+8,true):
            type===29||type===33?u32(v,at+8):
            type===36?Array.from({length:4},(_,j)=>u32(v,at+8+4*j)):null;
          return [u32(v,at),type,val];
        });
      };
      const linked=where=>{
        const offset=u32(v,where),count=u32(v,where+4);
        if(!count||count>32||offset<496||offset+48*count>v.byteLength)return [];
        return Array.from({length:count},(_,i)=>{
          const at=offset+48*i;
          const symbol=field=>u32(v,field+4)?str(field).replace(/[^a-zA-Z0-9._]/g,'?').slice(0,84):null;
          return [symbol(at+8),u32(v,at+24),params(at+16),u32(v,at+28),symbol(at+32),
            symbol(at+40),cmd.objects.get(u64(v,at))?.size];
        });
      };
      console.log("RBTRACE "+JSON.stringify({label,vertex:params(64),fragment:params(72),
        links:[linked(448),linked(456)],
        state:Array.from({length:5},(_,i)=>u32(v,96+4*i)),
        slots:Array.from({length:Math.min(u32(v,100),8)},(_,i)=>
          Array.from({length:9},(_,j)=>u32(v,128+i*40+j*4)))}));
    }`;
      return {contents:source.replace(marker,marker+log),loader:'js'};
    });
  }
  if(process.env.LAB_FIXED_TRACE==='1'){
    build.onLoad({filter:/\/app\/metal-pipeline\.mjs$/},({path})=>{
      const source=readFileSync(path,'utf8');
      const marker='  const n=api.compile_with_constants(profile,constants.length);';
      if(source.split(marker).length!==2)throw Error('Review fixed stage compiler');
      const log=`
  if(profile===10){
    const params=[];
    const d=new DataView(constants.buffer,constants.byteOffset,constants.length);
    for(let i=0;i<constants.length;i+=40){
      const type=d.getUint32(i+4,true);
      if(![29,33,37,41,45,49,50,52,53].includes(type))continue;
      const n=type===52?4:type===50?2:type>=45?1:type>=37?2:4;
      params.push([d.getUint32(i,true),type,d['getUint'+(8*n)](i+8,true)]);
    }
    console.log("LABFIXED "+JSON.stringify({result:Math.sign(n),rows:constants.length/40,params}));
  }`;
      return {contents:source.replace(marker,marker+log),loader:'js'};
    });
  }
  if(process.env.LAB_HOME_CPU!==undefined){
    const cpu=Number(process.env.LAB_HOME_CPU);
    if(!Number.isInteger(cpu)||cpu<0||cpu>=16)throw Error('Invalid virtual CPU number');
    build.onLoad({filter:/\/unkernel-lab\/worker\.mjs$/},({path})=>{
      const source=readFileSync(path,'utf8');
      const marker='ps -eo pcpu=,rss=,comm= --sort=-pcpu 2>/dev/null | head -5';
      if(source.split(marker).length!==2)throw Error('Review guest status poll');
      // The second poll is about 60 s into launchd. Do not bind the
      // process at exec, which would constrain all startup workers.
      // A thread created later can inherit its creator's affinity.
      const check=`
      if [ "$n" = 2 ]; then
        ui_pid=$(ps -eo pid=,comm= | awk '$2=="SpringBoard"{p=$1;count++} END{if(count==1) print p}')
        if [ -n "$ui_pid" ] && [ "$(cat /proc/$ui_pid/comm)" = SpringBoard ] &&
            taskset -pc ${cpu} "$ui_pid" >/dev/null 2>&1 &&
            awk '$1=="Cpus_allowed_list:" && $2=="${cpu}"{ok=1} END{exit !ok}' "/proc/$ui_pid/status"; then
          echo "[VM] Home leader affinity confirmed" ${cpu}
        else
          echo "[VM] Home leader affinity failed"
        fi
      fi`;
      return {contents:source.replace(marker,()=>marker+check),loader:'js'};
    });
  }
  if(process.env.LAB_START_WATCH==='1'){
    build.onLoad({filter:/\/unkernel-lab\/worker\.mjs$/},({path})=>{
      const source=readFileSync(path,'utf8');
      const marker='    // Occasional snapshots during boot';
      if(source.split(marker).length!==2)throw Error('Review early boot diagnostics');
      // Only the test harness enables this. Collect states of named guest
      // tasks after the usual connection window, without reading app data.
      const processes=`ps -eo state=,comm=,wchan= | awk '$2~/^(backboardd|SpringBoard|launchd|runningboardd|audiomxd|chronod|locationd|mediaserverd|notifyd|logd|metal-link|cfprefsd|dasd)$/ {print "EARLYPROC", $1, $2, $3}'`;
      const threads=`ps -eLo state=,comm=,wchan= | awk '$2~/^(backboardd|SpringBoard|launchd|runningboardd|mediaserverd|notifyd|logd|IOHIDEvent|metal-link|cfprefsd|dasd)$/ {print "EARLYTASK", $1, $2, $3}'`;
      const query=processes+'; '+threads;
      if(process.env.LAB_START_INLINE==='1'){
        // Use the existing first status poll so no new process runs or
        // sleeps in the guest before launchd starts its services.
        const poll='ps -eo pcpu=,rss=,comm= --sort=-pcpu 2>/dev/null | head -5';
        if(source.split(poll).length!==2)throw Error('Review guest status poll');
        const extra='\n      if [ "$n" = 1 ]; then '+query+'; fi';
        return {contents:source.replace(poll,()=>poll+extra),loader:'js'};
      }
      const watch='    write(`( sleep 27; '+query+' ) &\\n`);\n';
      // Optionally get a process snapshot before a successful first frame
      // would end the short trial. Preserve the later observation on stalls.
      const first=process.env.LAB_EARLY_LIST==='1'?
        '    write(`( sleep 10; '+processes.replace('EARLYPROC','STARTPROC')+' ) &\\n`);\n':'';
      return {contents:source.replace(marker,first+watch+marker),loader:'js'};
    });
  }
  if(process.env.LAB_SCANOUT==='1'){
    build.onLoad({filter:/\/unkernel-lab\/session\.mjs$/},({path})=>{
      const source=readFileSync(path,'utf8');
      const marker='  const stats={posted:0,sent:0,lastWriteMs:0};';
      const stage='      if(LAB_TIMELINE){';
      if([marker,stage].some(s=>source.split(s).length!==2))throw Error('Review scanout counters');
      const hz=Number(process.env.LAB_DRAG_HZ||0);
      const sweep=process.env.LAB_SWEEP==='1';
      const feedback=process.env.LAB_FRAME_MOVES==='1';
      if((hz||sweep||feedback)&&source.split('onInput(timed);').length!==2)throw Error('Review motion input');
      const wrap=hz||sweep||feedback?'import {sampleMoves,compareMoves,frameMoves} from "./move-sampling.mjs";\n':'';
      const compare='onInput(compareMoves(timed,hz=>postMessage({type:"motion-rate",hz})));';
      const install=feedback?'moves='+(sweep?
        'compareMoves(timed,hz=>postMessage({type:"motion-rate",hz}),true)':'frameMoves(timed)')+'; onInput(moves);':
        sweep?compare:hz?'onInput(sampleMoves(timed,'+hz+'));':'onInput(timed);';
      const display='  function show(frame,transfer) {',send='      postMessage(frame,transfer);';
      if(feedback&&[display,send].some(s=>source.split(s).length!==2))throw Error('Review motion feedback');
      const reuse=process.env.LAB_LOCALITY==='1'&&process.env.LAB_ACTIVITY==='1';
      const observe=reuse?'import {observeReuse} from "./locality.mjs";\n':'';
      const history=reuse?'  observeReuse(gpu.display,gpu.profile.scanout);\n':'';
      const contents=wrap+observe+'import {watchDisplay} from "./scanout.mjs";\n'+source
        .replace('onInput(timed);',install)
        .replace(display,feedback?'  let moves;\n'+display:display)
        .replace(send,feedback?send+'\n      moves?.frame();':send)
        .replace(marker,'  watchDisplay(gpu);\n'+history+marker)
        .replace(stage,'      if(!frame.swap)gpu.profile.scanout.panelFrames++;\n'+stage);
      return {contents,loader:'js'};
    });
  }
  if(process.env.LAB_ACTIVITY==='1'){
    const locality=process.env.LAB_LOCALITY==='1';
    const roles=process.env.LAB_LEADERS==='1';
    if(locality||roles)build.onLoad({filter:/\/unkernel-lab\/activity\.mjs$/},({path})=>{
      const source=readFileSync(path,'utf8'),site='JSON.stringify({started,at,counts,jit,';
      if(source.split(site).length!==2)throw Error('Review activity interval');
      const entries=[...(locality?['locality']:[]),...(roles?['leaders']:[])];
      return {contents:entries.map(x=>'import {'+x+'} from "./'+x+'.mjs";\n').join('')+
        source.replace(site,site+entries.map(x=>x+':'+x+'.take(),').join('')),loader:'js'};
    });
    // Use the SDK's own sample decoder and tier names. No extra reads of
    // guest code or memory in the sampler and no hooks in CPU execution.
    build.onLoad({filter:/\/vendor\/js\/core\/profile\.ts$/},({path})=>{
      let source=readFileSync(path,'utf8');
      if(locality){
        const site='const user = kind === KIND_USER;';
        if(source.split(site).length!==2)throw Error('Review SDK user time samples');
        const hook='if(user)locality.observe(comm,dv.getUint32(s+S_PID,true),dv.getUint32(s+S_TGID,true),dv.getUint16(s+S_CPU,true),TIERS[dv.getUint8(s+S_TIER)]??"none",dv.getBigUint64(s+S_BLOCK,true));';
        source='import {locality} from "../../../locality.mjs";\n'+source.replace(site,site+'\n\t\t'+hook);
      }
      if(process.env.LAB_LIBRARIES==='1'){
        const index=JSON.parse(readFileSync(new URL('./tmp/ios-stages.json',import.meta.url),'utf8'));
        const site='const where = proc === undefined';
        if(source.split(site).length!==2)throw Error('Review SDK sample offsets');
        source='import {sampleComponent} from "../../../activity.mjs";\nconst stageIndex='+JSON.stringify(index)+';\n'+
          source.replace(site,'if(user)sampleComponent(stageIndex,path,off,TIERS[tier],comm);\n\t\t'+site);
        if(roles){
          const reasons=process.env.LAB_ENGINE==='reasons';
          const validate=reasons?'if(user&&(this.rec!==72||dv.getUint32(s+68,true)!==0x54504a31))throw Error("Missing CPU diagnostic");':'';
          const extra=reasons?',dv.getUint32(s+64,true)':'';
          const observe=validate+'if(user)leaders.observe(stageIndex,path,off,TIERS[tier],comm,dv.getUint32(s+S_PID,true),dv.getUint32(s+S_TGID,true),dv.getUint16(s+S_CPU,true)'+extra+');';
          source='import {leaders} from "../../../leaders.mjs";\n'+source.replace(site,observe+'\n\t\t'+site);
        }
      }
      const marker='const comm = decoder.decode(u8.slice(s + S_COMM, end));';
      if(source.split(marker).length!==2)throw Error('Review SDK time samples');
      const hook='if(kind!==KIND_INSN)sample(comm,kind===KIND_IDLE?"idle":kind===KIND_KERNEL?"kernel":TIERS[dv.getUint8(s+S_TIER)]??"none");';
      return {contents:'import {sample} from "../../../activity.mjs";\n'+source.replace(marker,marker+'\n\t\t'+hook),loader:'ts'};
    });
  }
  // Request a real device with no optional compression support for the
  // portability trial, even on a GPU that could expose it.
  const noF16=process.env.LAB_NO_F16==='1';
  if(process.env.LAB_NO_ASTC==='1'||noF16||completions){
    build.onLoad({filter:/\/app\/guest-metal\.mjs$/},({path})=>{
      let contents=readFileSync(path,'utf8');
      if(completions){
        const inline='op===9||op===10',size='const size=code===2?n:';
        if(contents.split(inline).length!==2||contents.split(size).length!==2)throw Error('Review completion mailbox');
        contents=contents.replace(inline,inline+'||op===11').replace(size,size+'code===11?4:');
      }
      if(noF16){
        const f16="if(adapter.features.has('shader-f16'))";
        if(contents.split(f16).length!==2)throw Error('Review f16 feature test');
        contents=contents.replace(f16,'if(false)');
      }
      if(process.env.LAB_NO_ASTC!=='1')return {contents,loader:'js'};
      const cond="if(adapter.features.has('texture-compression-astc'))";
      if(contents.split(cond).length!==2)throw Error('Review compression test');
      return {contents:contents.replace(cond,'if(false)'),loader:'js'};
    });
  }
  build.onLoad({filter:/\/vendor\/js\/(core\/jit|web\/(cpu|web-cpu-entry))\.ts$/},({path})=>{
    let contents=readFileSync(path,'utf8');
    function once(a,b){
      if(contents.split(a).length!==2)throw Error('Review adapter for '+path);
      contents=contents.replace(a,b);
    }
    if(path.endsWith('/jit.ts')){
      // The pinned browser SDK normally reads this opt-in only in Node.
      // Select its existing per-block WASM function layout in both workers.
      once('hostEnv("KW_JIT_V2") === "1"', 'this.#tail && LAB_JIT_V2');
      if(process.env.LAB_ASYNC_JIT==='1'&&process.env.LAB_OFFVCPU_EMIT==='1'){
        once('(this.#wideMul ? CAP_WIDE_MUL : 0);', '(this.#wideMul ? CAP_WIDE_MUL : 0) | 2048;');
      }
      if(process.env.LAB_PHASE==='1'){
        once('return this.#cost();','return phaseCost(this.#cost());');
        contents='import {phaseCost} from "../../../modules.mjs";\n'+contents;
      }
      if(process.env.LAB_ASYNC_JIT==='1'){
        once('if (st.retained >= this.#nudgeAt) this.#nudge();',
          'if (st.retained >= this.#nudgeAt && (!isTouchActive() || st.retained >= (this.#limit >> 1))) this.#nudge();');
        once('\t#saved = new Map<number, unknown>();',
          '\t#saved = new Map<number, unknown>();\n\t#asyncGen = new Map<number, number>();\n\t#asyncPending = new Map<number, { gen: number; flags: number }>();\n\t#liveInst = new WeakMap<WebAssembly.Module, { inst: WebAssembly.Instance; refs: number; mod: WebAssembly.Module }>();\n\t#slotRec = new Map<number, { inst: WebAssembly.Instance; refs: number; mod: WebAssembly.Module }>();');
        once('export class JitHost {',
          `/** A region of a super-module, and the slot and compile it was planned for. */
interface PackedEntry { slot: number; gen: number; key: bigint; exportName: string }

export class JitHost {`);
        once('\t\tthis.#buf = undefined;\n\t}',
          `\t\tthis.#buf = undefined;
\t\tattachAsyncInstaller((slot: number, gen: number, module: WebAssembly.Module, exportName = "f") => this.#installAsync(slot, gen, module, exportName),
\t\t\t(entries: PackedEntry[], module: WebAssembly.Module) => this.#swapPackedAsync(entries, module),
\t\t\t(slot?: number, gen?: number) => this.#failAsync(slot, gen));
\t}
\t/**
\t * The compile a slot waits for failed. Stop waiting: kwemu interprets the block through the stub, or keeps
\t * running the code it was growing, until it compiles into the slot again or frees it. #saved stays for that.
\t * Without a slot: every one that waits.
\t */
\t#failAsync(slot?: number, gen?: number): void {
\t\tif (slot === undefined) {
\t\t\tfor (const [waiting, pend] of [...this.#asyncPending]) this.#failAsync(waiting, pend.gen);
\t\t\treturn;
\t\t}
\t\tif (this.#asyncPending.get(slot)?.gen !== gen) return;
\t\tthis.#asyncPending.delete(slot);
\t\tthis.stats.failed++;
\t\tthis.#warn("async compile into slot " + slot + " failed");
\t\tthis.#publish();
\t}
\t#releaseSlotRec(slot: number): void {
\t\tconst old = this.#slotRec.get(slot);
\t\tif (!old) return;
\t\tthis.#slotRec.delete(slot);
\t\tif (--old.refs === 0) {
\t\t\tthis.#liveInst.delete(old.mod);
\t\t\tthis.#freed();
\t\t}
\t}
\t#acquireInst(module: WebAssembly.Module, mem: WebAssembly.Memory, table: WebAssembly.Table): { inst: WebAssembly.Instance; refs: number; mod: WebAssembly.Module } {
\t\tlet rec = this.#liveInst.get(module);
\t\tif (!rec) {
\t\t\tconst inst = new WebAssembly.Instance(module, { env: { memory: mem, table } });
\t\t\trec = { inst, refs: 0, mod: module };
\t\t\tthis.#liveInst.set(module, rec);
\t\t\tthis.#fin?.register(inst, 0);
\t\t}
\t\treturn rec;
\t}
\t#installAsync(slot: number, gen: number, module: WebAssembly.Module, exportName = "f"): boolean {
\t\tconst pend = this.#asyncPending.get(slot);
\t\tif (!pend || pend.gen !== gen || !this.#table || !this.stats.enabled) return false;
\t\tlet rec: { inst: WebAssembly.Instance; refs: number; mod: WebAssembly.Module } | undefined;
\t\ttry {
\t\t\tconst mem = this.#opts.memory();
\t\t\trec = this.#acquireInst(module, mem, this.#table as unknown as WebAssembly.Table);
\t\t\tconst f = rec.inst.exports[exportName];
\t\t\tif (typeof f !== "function") throw new Error("the module exports no function " + exportName);
\t\t\tif ((pend.flags & WARM) && !(typeof LAB_SKIP_ASYNC_WARM !== "undefined" && LAB_SKIP_ASYNC_WARM)) (f as (x: bigint, cpu: bigint, irqp: bigint, jl: bigint) => bigint)(0n, 0n, 0n, 0n);
\t\t\tthis.#table.set(this.#big ? BigInt(slot) : slot, f);
\t\t\trec.refs++;
\t\t\tthis.#releaseSlotRec(slot);
\t\t\tthis.#slotRec.set(slot, rec);
\t\t\tthis.#asyncPending.delete(slot);
\t\t\treturn true;
\t\t} catch {
\t\t\t// The slot still has what it had before: the stub, or the code it was growing.
\t\t\tif (rec && rec.refs === 0) { this.#liveInst.delete(module); this.#freed(); }
\t\t\tthis.#failAsync(slot, gen);
\t\t\treturn false;
\t\t}
\t}
\t/**
\t * Point live slots at the same code inside a super-module; returns how many moved. A slot that was
\t * freed, overwritten or is being recompiled since the pack was planned keeps what it has.
\t */
\t#swapPackedAsync(entries: PackedEntry[], module: WebAssembly.Module): number {
\t\tconst table = this.#table;
\t\tif (!table || !this.stats.enabled) return 0;
\t\tlet rec: { inst: WebAssembly.Instance; refs: number; mod: WebAssembly.Module } | undefined;
\t\tlet swapped = 0;
\t\ttry {
\t\t\tfor (const { slot, gen, key, exportName } of entries) {
\t\t\t\tconst old = this.#slotRec.get(slot);
\t\t\t\tif (!old || this.#asyncGen.get(slot) !== gen || slotKey(slot) !== key || this.#asyncPending.has(slot)) continue;
\t\t\t\trec ??= this.#acquireInst(module, this.#opts.memory(), table as unknown as WebAssembly.Table);
\t\t\t\tconst f = rec.inst.exports[exportName];
\t\t\t\tif (typeof f !== "function" || old === rec) continue;
\t\t\t\ttable.set(this.#big ? BigInt(slot) : slot, f);
\t\t\t\trec.refs++;
\t\t\t\tthis.#releaseSlotRec(slot);
\t\t\t\tthis.#slotRec.set(slot, rec);
\t\t\t\tswapped++;
\t\t\t}
\t\t} catch {
\t\t\t// Out of memory: the slots not reached keep the code they have.
\t\t}
\t\tif (rec?.refs === 0) { this.#liveInst.delete(module); this.#freed(); }
\t\tthis.#publish();
\t\treturn swapped;
\t}`);
        once(`\t\t\tconst view = new Uint8Array(mem.buffer, p, n);
\t\t\tconst module = new WebAssembly.Module(mem.buffer instanceof ArrayBuffer ? view : view.slice());
\t\t\tconst f = new WebAssembly.Instance(module, { env: { memory: mem, table: table as unknown as WebAssembly.Table } }).exports.f;
\t\t\tif (typeof f !== "function") throw new Error("the module exports no function f");
\t\t\t// cpu = 0: f returns at once, after V8 has compiled it (flags bit 0).
\t\t\tif (flags & WARM) (f as (x: bigint, cpu: bigint, irqp: bigint, jl: bigint) => bigint)(0n, 0n, 0n, 0n);
\t\t\tconst idx = this.#big ? BigInt(slot) : slot;
\t\t\tconst prev = table.get(idx);
\t\t\ttable.set(idx, f);
\t\t\tthis.#fin?.register(module, 0);
\t\t\t// A compile into an installed slot (after a second kw_cpu_init,
\t\t\t// which forgets slots) replaces it and keeps the original stub.
\t\t\tif (this.#saved.has(slot)) this.#freed();
\t\t\telse this.#saved.set(slot, prev);`,
          `\t\t\tconst view = new Uint8Array(mem.buffer, p, n);
\t\t\tconst gen = (this.#asyncGen.get(slot) ?? 0) + 1;
\t\t\tconst idx = this.#big ? BigInt(slot) : slot;
\t\t\tconst compiledRes = compileOrDefer(mem.buffer instanceof ArrayBuffer ? view : view.slice(), !(mem.buffer instanceof ArrayBuffer), slot, gen, flags);
\t\t\tif (compiledRes === false) {
\t\t\t\treturn -1;
\t\t\t}
\t\t\tthis.#asyncGen.set(slot, gen);
\t\t\tif (compiledRes === null) {
\t\t\t\t// flags bit 1 (compile_keep_live): in-place exit_grow preserves 0..old_n-1
\t\t\t\t// in exact slot order; keep the existing compiled function live in table[slot]
\t\t\t\t// until #installAsync swaps the grown region in atomically (zero interpreter dip!).
\t\t\t\tif (!(flags & 2)) {
\t\t\t\t\tif (this.#saved.has(slot)) {
\t\t\t\t\t\ttable.set(idx, this.#saved.get(slot));
\t\t\t\t\t\tthis.#releaseSlotRec(slot);
\t\t\t\t\t} else {
\t\t\t\t\t\tthis.#saved.set(slot, table.get(idx));
\t\t\t\t\t}
\t\t\t\t} else if (!this.#saved.has(slot)) {
\t\t\t\t\tthis.#saved.set(slot, table.get(idx));
\t\t\t\t}
\t\t\t\tthis.#asyncPending.set(slot, { gen, flags });
\t\t\t\tst.compiled++;
\t\t\t\tst.bytes += n;
\t\t\t\treturn 0;
\t\t\t}
\t\t\tthis.#asyncPending.delete(slot);
\t\t\tconst module = compiledRes instanceof WebAssembly.Module ? compiledRes : compiledRes.module;
\t\t\tconst exportName = compiledRes instanceof WebAssembly.Module ? "f" : compiledRes.exportName;
\t\t\tconst rec = this.#acquireInst(module, mem, table as unknown as WebAssembly.Table);
\t\t\tconst f = rec.inst.exports[exportName];
\t\t\tif (typeof f !== "function") {
\t\t\t\tif (rec.refs === 0) { this.#liveInst.delete(module); this.#freed(); }
\t\t\t\tthrow new Error("the module exports no function " + exportName);
\t\t\t}
\t\t\t// cpu = 0: f returns at once, after V8 has compiled it (flags bit 0).
\t\t\ttry {
\t\t\t\tif (flags & WARM) (f as (x: bigint, cpu: bigint, irqp: bigint, jl: bigint) => bigint)(0n, 0n, 0n, 0n);
\t\t\t} catch (e) {
\t\t\t\tif (rec.refs === 0) { this.#liveInst.delete(module); this.#freed(); }
\t\t\t\tthrow e;
\t\t\t}
\t\t\tconst prev = table.get(idx);
\t\t\trec.refs++;
\t\t\tthis.#releaseSlotRec(slot);
\t\t\tthis.#slotRec.set(slot, rec);
\t\t\ttable.set(idx, f);
\t\t\tnoteSlot(slot, gen);
\t\t\tif (!this.#saved.has(slot)) this.#saved.set(slot, prev);`);
        once(`\t\t\tthis.#table.set(this.#big ? BigInt(slot) : slot, orig);
\t\t\tthis.#saved.delete(slot);
\t\t\tthis.#freed();`,
          `\t\t\tthis.#asyncGen.set(slot, (this.#asyncGen.get(slot) ?? 0) + 1);
\t\t\tthis.#asyncPending.delete(slot);
\t\t\tnoteSlot(slot, 0);
\t\t\tthis.#table.set(this.#big ? BigInt(slot) : slot, orig);
\t\t\tthis.#saved.delete(slot);
\t\t\tthis.#releaseSlotRec(slot);`);
      }else{
        once('new WebAssembly.Module(mem.buffer instanceof ArrayBuffer ? view : view.slice())',
          'mem.buffer instanceof ArrayBuffer ? compile(view) : compile(view.slice(),true)');
      }
    }else if(path.endsWith('/cpu.ts')){
      once('w.postMessage(init);','initWorker(w,init);');
      once('new URL("./web-cpu-entry.ts",','new URL("./web-cpu-entry.js",');
    }else{
      once('const init = e.data;','const init = e.data; monitor(init.modules, init.cpu, init.jitPort, init.jitAsyncPorts ?? init.jitAsyncPort);');
    }
    return {contents:'import {monitor,compile,compileOrDefer,attachAsyncInstaller,noteSlot,slotKey,initWorker,isTouchActive} from "../../../modules.mjs";\n'+contents,loader:'ts'};
  });
}};
