// SPDX-License-Identifier: AGPL-3.0-only
// Only the boot worker has the VM handle. No archive bytes or filenames
// are included in commands, telemetry or network requests.
const states=new Set(['validating','extracting','queued','waiting','checking',
  'moving','registering','restoring','recovery']);
const terminal=new Set(['invalid','failed','restored','error','unconfirmed','installed','requested']);
const validId=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/.test(s)&&!s.includes('..');
export const maxIPA=128*1024*1024;

export function ipaIssue(file){
  if(!(file instanceof Blob)||typeof file.name!=='string'||!file.name.toLowerCase().endsWith('.ipa'))
    return 'Choose one .ipa file.';
  if(file.size<22)return 'This IPA file is empty or incomplete.';
  if(file.size>maxIPA)return 'Choose a smaller IPA. The limit is 128 MiB.';
  return '';
}

async function transfer(file,stream,notify){
  const writer=stream.getWriter();
  try{
    if(file){
      let sent=0,last=-1;
      while(sent<file.size){
        const part=new Uint8Array(await file.slice(sent,sent+131072).arrayBuffer());
        if(!part.length)throw Error('Short read');
        await writer.write(part);
        sent+=part.length;
        const percent=Math.floor(sent*100/file.size);
        if(percent!==last)notify({state:'transfer',percent});
        last=percent;
      }
    }
    await writer.close();
  }finally{writer.releaseLock();}
}

async function messages(stream,notify){
  let pending='',end;
  for await(const chunk of stream.pipeThrough(new TextDecoderStream())){
    pending+=chunk;
    if(pending.length>16384)throw Error('Long installer response');
    for(let i;(i=pending.indexOf('\n'))>=0;){
      const record=JSON.parse(pending.slice(0,i));
      pending=pending.slice(i+1);
      const {state,name,detail,bundle}=record;
      if(end||(!states.has(state)&&!terminal.has(state))||
        (name!==undefined&&typeof name!=='string')||(detail!==undefined&&typeof detail!=='string'))
        throw Error('Invalid installer response');
      const message={state,name:name?.slice(0,255),detail:detail?.slice(0,260),bundle,
        seconds:Number.isSafeInteger(record.seconds)?record.seconds:0};
      if(terminal.has(state))end=message;
      else notify(message);
    }
  }
  if(pending||!end)throw Error('Missing receipt');
  return end;
}

async function run(vm,script,file,open,notify,publicData){
  const proc=await vm.spawn('/usr/bin/python3',
    ['-I','-S','-u','-c',script,open?'open':publicData?'install-public':'install',open||String(file.size)],
    {pty:false,user:'root',cwd:'/',timeout:16000});
  let timer;
  try{
    const [result,exit,sent]=await Promise.race([
      Promise.all([messages(proc.stdout,notify),proc.ended,
        transfer(file,proc.stdin,notify).then(()=>true,()=>false),proc.stderr.cancel()]),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timeout')),open?30000:900000);})
    ]);
    if(exit.type!=='exit'||exit.code!==0||(!sent&&result.state!=='error')||
       (result.state==='requested'&&!open)||(result.state==='installed'&&(open||!validId(result.bundle))))
      throw Error('Incomplete guest operation');
    return result;
  }finally{
    clearTimeout(timer);
    await proc.close().catch(()=>{});
  }
}

export function createInstaller(script,emit,publicData=false){
  const apps=new Map();
  let active=false;
  return {
    get busy(){return active;},
    async request(vm,{file,open}){
      if(active)return;
      const invalid=open?(!apps.has(open)||file?'Choose an installed app.':''):ipaIssue(file);
      if(!vm||invalid){emit({state:'error',detail:invalid||'Resume the session first.',done:true});return;}
      active=true;
      let result;
      try{
        emit({state:open?'opening':'transfer',name:apps.get(open),percent:0});
        result=await run(vm,script,file,open,value=>{if(active)emit(value);},publicData);
        if(result.state==='installed')apps.set(result.bundle,result.name||result.bundle);
        if(result.state==='requested')result.name=apps.get(open);
      }catch{
        result={state:'error',detail:open?'Could not request launch. Try the app icon in iOS.':
          'No confirmation from the installer. Check iOS and the prepared disks before retrying.'};
      }finally{active=false;}
      emit({...result,done:true});
    }
  };
}
