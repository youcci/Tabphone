// SPDX-License-Identifier: AGPL-3.0-only
// Only the first fresh system start can be retried. Once iOS offers the
// panel, the user may have input or saved state. Do not recover there.
export function bootMonitor(){
  let probe=false,boot=false,early=false,disabled=false,text='',anchor,count=0;
  return ({type,value})=>{
    if(disabled)return false;
    if(type==='sample'&&value.label==='metal')probe=value.detail?.readbacks?.length===18;
    if(type==='boot')boot=true;
    if(type==='tty'&&boot){
      text=(text+value).slice(-4096);
      if(text.includes('Early boot complete'))early=true;
      if(text.includes('panel link on')||text.includes('BOOTEXIT='))disabled=true;
    }
    if(['frame','power','panel','refused','saved','error'].includes(type))disabled=true;
    if(type==='gpu'&&/rejected|failed|lost/i.test(value))disabled=true;
    if(type!=='stats'||!probe||!boot||!early||disabled)return false;
    const {time,read,compiled,relay,failed,posted,sent,updates}=value;
    if(![time,read,compiled,relay].every(v=>Number.isSafeInteger(v)&&v>=0)||
      failed!==0||posted!==0||sent!==0||updates!==0){
      disabled=true;
      return false;
    }
    // Require a quiet Metal link and negligible CPU/disk progress across
    // three consecutive 15 s observations. Time alone never starts a retry.
    if(!anchor||time<=anchor.time||relay!==anchor.relay||read<anchor.read||
      read-anchor.read>24||compiled<anchor.compiled||compiled-anchor.compiled>320){
      anchor={time,read,compiled,relay};
      count=1;
      return false;
    }
    return ++count>=3&&time>=45&&time-anchor.time>=29;
  };
}

export async function recoverBoot(start,notify,signal){
  const stalled=Error('No display service after two cold starts. Select Start to try again.');
  for(let attempt=1;attempt<=2;attempt++){
    signal.throwIfAborted();
    const monitor=bootMonitor();
    try{
      return await start((message,input)=>{
        notify(message,input);
        if(monitor(message))throw stalled;
      },attempt);
    }catch(error){
      if(error!==stalled||attempt===2)throw error;
      // The first worker has already terminated and its overlay has been
      // discarded by runGuest's finally block. The input files are read-only.
      signal.throwIfAborted();
      notify({type:'retry',value:2});
    }
  }
}
