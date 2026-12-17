// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createInstaller,ipaIssue,maxIPA} from './ipa.mjs';

const file=new File([new Uint8Array(327691)],'My $(test) name.ipa');
const installed={state:'installed',name:'Hello',bundle:'dev.tabphone.hello'};
function guest(response,exit=0){
  const calls=[];
  return {calls,async spawn(cmd,args,options){
    const call={cmd,args,options,received:0,closed:false};
    calls.push(call);
    let finish;
    const stdout=new ReadableStream({start(controller){
      finish=async()=>{
        for(const row of await response){
          const bytes=new TextEncoder().encode(JSON.stringify(row)+'\n');
          controller.enqueue(bytes.slice(0,7));
          controller.enqueue(bytes.slice(7));
        }
        controller.close();
      };
    }});
    return {
      stdout,stderr:new ReadableStream(),
      stdin:new WritableStream({write(chunk){
        assert(chunk.length<=131072);
        call.received+=chunk.length;
      },close:finish}),
      ended:Promise.resolve({type:'exit',code:exit}),
      async close(){call.closed=true;}
    };
  }};
}
test('IPA picker limits the extension and size before sending',()=>{
  assert(ipaIssue(null));
  assert(ipaIssue(new File([],'empty.ipa')));
  assert(ipaIssue(new File([file],'wrong.zip')));
  assert.equal(ipaIssue(new File([file],'Valid.IPA')),'');
  const big=new File([file],'huge.ipa');
  Object.defineProperty(big,'size',{value:maxIPA+1});
  assert.match(ipaIssue(big),/128/);
});
test('Streams file chunks over pipes with fixed arguments and awaits terminal receipt',async()=>{
  const results=[],installer=createInstaller('code',d=>results.push(d));
  const vm=guest([{state:'queued'},{state:'checking'},installed]);
  await installer.request(vm,{file});
  assert.equal(installer.busy,false);
  const [call]=vm.calls;
  assert.equal(call.cmd,'/usr/bin/python3');
  assert.deepEqual(call.args,['-I','-S','-u','-c','code','install',String(file.size)]);
  assert.equal(call.received,file.size);
  assert(call.closed);
  assert(!JSON.stringify(call).includes(file.name));
  assert.deepEqual(results.filter(r=>r.done).map(r=>r.state),['installed']);
  assert.equal(results.at(-1).bundle,installed.bundle);
  const opened=guest([{state:'requested'}]);
  await installer.request(opened,{open:installed.bundle});
  assert.deepEqual(opened.calls[0].args.slice(-2),['open',installed.bundle]);
  assert.equal(results.at(-1).name,'Hello');
  assert.equal(opened.calls[0].received,0);
});
test('Malformed, failed, timed out and intermediate responses do not enable launch',async()=>{
  for(const [records,exit] of [[[installed],1],[[{...installed,bundle:'-shutdown'}]],
    [[{state:'checking'}]],[[{state:'invalid',detail:'No executable'}]],
    [[{state:'unconfirmed'}]],[[{state:'registered'}]],[[installed,installed]],[[]]]){
    const events=[],installer=createInstaller('code',e=>events.push(e)),vm=guest(records,exit);
    await installer.request(vm,{file});
    assert.notEqual(events.at(-1).state,'installed');
    assert(events.at(-1).done);
    for(const id of [installed.bundle,'-shutdown','dev.test\n-uninstall example'])
      await installer.request(vm,{open:id});
    assert.equal(vm.calls.length,1);
    assert.equal(installer.busy,false);
  }
});
test('One installation at a time and no RPC on missing session',async()=>{
  let complete;
  const vm=guest(new Promise(r=>{complete=r;}));
  const installer=createInstaller('code',()=>{});
  await installer.request(null,{file});
  const first=installer.request(vm,{file});
  assert(installer.busy);
  await installer.request(vm,{file});
  assert.equal(vm.calls.length,1);
  complete([installed]);
  await first;
  assert(!installer.busy);
});

test('public data is selected by the boot configuration and only on install',async()=>{
  const vm=guest([installed]);
  await createInstaller('code',()=>{}).request(vm,{file,publicData:true});
  assert.equal(vm.calls[0].args.at(-2),'install');
  const online=createInstaller('code',()=>{},true);
  await online.request(vm,{file});
  assert.equal(vm.calls[1].args.at(-2),'install-public');
  const launch=guest([{state:'requested'}]);
  await online.request(launch,{open:installed.bundle});
  assert.deepEqual(launch.calls[0].args.slice(-2),['open',installed.bundle]);
});
