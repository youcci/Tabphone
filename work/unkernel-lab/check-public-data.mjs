// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fetchRoutes} from './vendor/js/core/net-fetch.ts';
import {publicRoutes,services,connectSources} from './public-data.mjs';

const name='moschee-stage-v1.test';
const local='http://'+name;
const path='/api/public/organizations?search=A%20B';

test('only public reads reach the matching HTTPS service',async()=>{
  const calls=[],reports=[];
  const routes=publicRoutes(n=>reports.push(n),async (url,options)=>{
    calls.push({url,options});
    return new Response('[]',{headers:{'Content-Type':'application/json','content-length':'77',
      'content-encoding':'gzip','Set-Cookie':'session=test'}});
  });
  for(const [host,origin] of Object.entries(services)){
    const r=await routes[host](new Request('http://'+host+path,{headers:{
      'X-App-Token':'public-id',Cookie:'cookie',Authorization:'private','X-Other':'other'}}));
    const {url,options}=calls.at(-1);
    assert.equal(url,origin+path);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.mode,'cors');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.deepEqual([...options.headers],[['accept','application/json'],['x-app-token','public-id']]);
    assert.deepEqual([...r.headers],[['content-type','application/json']]);
    assert.deepEqual(await r.json(),[]);
    assert(connectSources.split(' ').includes(origin+'/api/public/'));
  }
  assert.deepEqual(reports,[200,200]);
});

test('no forwarding of other hosts, login, writes or escaped paths',async()=>{
  let called=false;
  const route=publicRoutes(()=>{},async()=>{called=true})[name];
  for(const url of ['https://example.org'+path,'http://127.0.0.1'+path,local+'/api/auth',
      local+'/api/public/../auth',local+'/api/public/%2e%2e/session',local+'//other'+path,
      local+'/api/public/a%2Fb',local+'/api/public/a%255Cb']){
    assert.equal((await route(new Request(url))).status,403);
  }
  assert.equal((await route(new Request(local+path,{method:'POST'}))).status,403);
  assert(!called);
});

test('browser fetch failures report only status and allow retry',async()=>{
  const reports=[];
  const route=publicRoutes(n=>reports.push(n),async()=>{
    if(!reports.length)throw Error('details of a private query');
    return new Response(null,{status:204});
  })[name];
  const result=await route(new Request(local+path));
  assert.equal(result.status,502);
  assert.equal(await result.text(),'');
  assert.equal((await route(new Request(local+path))).status,204);
  assert.deepEqual(reports,[0,204]);
});

test('unkernel resolves only virtual hosts and sends a decoded response through guest TCP',async()=>{
  const net=fetchRoutes(undefined,publicRoutes(()=>{},async()=>new Response('[]',{
    headers:{'content-type':'application/json','content-length':'55','content-encoding':'br'}})));
  try{
    await assert.rejects(net.lookup('example.org'),{code:'ENOTFOUND'});
    const [host]=await net.lookup(name);
    assert.match(host,/^198\.51\.100\./);
    const encoded=new TextEncoder();
    const exchange=(port,request)=>new Promise((resolve,reject)=>{
      const bytes=[];
      const conn=net.connect({host,port},{
        onConnect(){conn.write(encoded.encode(request));},
        onData(data){bytes.push(data)},onEnd(){},
        onClose(error){if(error)reject(error);else resolve(Buffer.concat(bytes).toString())}
      });
    });
    const wire=await exchange(80,'GET '+path+' HTTP/1.1\r\nHost: '+name+'\r\nConnection: close\r\n\r\n');
    assert.match(wire,/^HTTP\/1.1 200/);
    assert.match(wire,/Transfer-Encoding: chunked/);
    assert.match(wire,/\r\n2\r\n\[\]\r\n0\r\n\r\n$/);
    await assert.rejects(exchange(443,''),/refused/);
  }finally{net.close()}
});
