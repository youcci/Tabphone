// SPDX-License-Identifier: AGPL-3.0-only
// Test the distributable server and unkernel transport in a normal tab.
// --online explicitly sends HEAD / to example.com and a DNS query to 1.1.1.1.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const child=spawn(process.execPath,[resolve(process.argv[2],'start.cjs')],{stdio:['ignore','pipe','inherit']});
const lines=createInterface({input:child.stdout});
let browser;
try{
  let origin;
  for await(const line of lines)if(line.startsWith('http://127.0.0.1:')){origin=line;break;}
  assert.ok(origin);
  assert.equal((await fetch(new URL('/',origin))).status,404);
  for(const name of ['data.img','rootfs.img','start.cjs','wisp/','NOTICES.txt?x=1'])
    assert.equal((await fetch(origin+name)).status,404);
  browser=await chromium.launch({channel:'chromium',headless:true,chromiumSandbox:true});
  const p=await browser.newPage();
  const sockets=[],errors=[];
  p.on('websocket',s=>sockets.push(s.url()));
  p.on('pageerror',err=>errors.push(err.message));
  const res=await p.goto(origin);
  assert.equal(res.headers()['referrer-policy'],'no-referrer');
  assert.equal(res.headers()['cache-control'],'no-store');
  assert.ok(await p.evaluate(()=>crossOriginIsolated&&!!navigator.gpu&&!!WebAssembly.Suspending));
  assert.equal(await p.isChecked('#publicData'),false);
  assert.match(await p.innerText('#publicAccess'),/Internet access for all apps/);
  const plain=await p.evaluate(async()=>{
    const worker=await fetch('./worker.js').then(r=>r.text());
    return !worker.includes('def public_data_files(')&&!worker.includes('NSExceptionAllowsInsecureHTTPLoads');
  });
  assert.equal(plain,true);
  assert.equal(sockets.length,0);
  if(process.argv.includes('--boot')){
    await p.setInputFiles('#files',['rootfs.img','data.img'].map(name=>
      fileURLToPath(new URL('../../inputs/'+name,import.meta.url))));
    await p.click('#start');
    await p.waitForFunction(()=>document.querySelector('#screen').dataset.checkpoint==='running'||
      document.querySelector('#status').textContent==='Run failed',null,{timeout:220000});
    assert.equal(await p.getAttribute('#screen','data-checkpoint'),'running');
    assert.match(await p.textContent('#probe'),/18 QuartzCore glass checks passed/);
    await p.click('#stop');
    await p.waitForSelector('#start:enabled');
    assert.equal(sockets.length,0);
    console.log('Offline guest booted to the display service and passed 18 glass checks without a relay connection.');
  }
  if(process.argv.includes('--online')){
    // Use the same backend as the guest, independently of any private disks.
    const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('../relay-net.mjs',import.meta.url))],
      globalName:'networkCheck',format:'iife',bundle:true,write:false});
    await p.evaluate(outputFiles[0].text+'\nwindow.openTestNetwork=networkCheck.relayNetwork;');
    const result=await p.evaluate(async()=>{
      const net=window.openTestNetwork(()=>{});
      const [host]=await net.lookup('example.com');
      try{
        const tcp=new Promise((ok,fail)=>{
          let data='';
          const conn=net.connect({host,port:80},{
            onConnect(){
              conn.write(new TextEncoder().encode('HEAD / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n'));
            },
            onData(b){data+=new TextDecoder().decode(b);if(data.includes('\r\n'))ok(data.split('\r\n')[0]);},
            onDrain(){},onEnd(){conn.end();},onClose(e){fail(e||Error('early close'));}
          });
        });
        const udp=new Promise((ok,fail)=>{
          const s=net.udp({host:'1.1.1.1',port:53},{
            onMessage(b){ok(b.length>=12&&b[0]===13&&b[1]===15&&(b[2]&128)!==0&&(b[3]&15)===0&&b[7]>0);},
            onClose(e){fail(e||Error('early UDP close'));}
          });
          s.send(Uint8Array.from([13,15,1,0,0,1,0,0,0,0,0,0,7,...new TextEncoder().encode('example'),3,99,111,109,0,0,1,0,1]));
        });
        return await Promise.race([Promise.all([tcp,udp]),new Promise((_,fail)=>setTimeout(()=>fail(Error('network timeout')),20000))]);
      }finally{net.close();}
    });
    assert.match(result[0],/^HTTP\/1\.[01] 200/);
    assert.equal(result[1],true);
    assert.equal(sockets.length,1);
    assert.equal(sockets[0],origin.replace('http:','ws:')+'wisp/');
    console.log('TCP HEAD:',result[0],'UDP DNS reply:',result[1]);
  }
  assert.deepEqual(errors,[]);
  console.log('Normal browser, offline default, isolated memory, private paths and plain installer verified.');
}finally{
  await browser?.close();
  child.kill('SIGTERM');
}
