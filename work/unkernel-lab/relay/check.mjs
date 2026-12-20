// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import {once,EventEmitter} from 'node:events';
import {setImmediate as tick} from 'node:timers/promises';
import {Readable} from 'node:stream';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {WebSocket} from 'ws';
import {destination,attachRelay,relaySession} from './outbound.mjs';
import {visitorPage} from '../visitor.mjs';

test('private website defaults offline and preserves the existing static option',()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  assert.match(visitorPage(html),/moschee.io public data/);
  const internet=visitorPage(html,true);
  assert.match(internet,/Internet access for all apps/);
  assert.doesNotMatch(internet,/moschee|id="publicData"[^>]*checked/);
});

test('reject local addresses, aliases and invalid hostnames before DNS',async()=>{
  for(const name of ['localhost','test.local','x.localhost','a.home.arpa','bad.internal',
    'example.com:44','1.0xff','0x7f.0.0.1','a..b','user@outside.com','1.2.3.900',
    '127.0.0.1','10.2.3.4','192.168.10.2','169.254.169.254','198.18.1.1','224.0.0.1',
    '0.0.0.0','::1','172.16.0.5','100.64.24.85','192.0.2.5','255.255.255.255']){
    await assert.rejects(destination(name,()=>assert.fail('unexpected DNS')),{code:'EACCES'});
  }
});

test('reject DNS answers containing any nonpublic address and pin the approved address',async()=>{
  const name='example.com';
  for(const addresses of [[],['10.1.2.3'],['1.1.1.1','127.0.0.1'],['169.254.169.254'],['::1']])
    await assert.rejects(destination(name,async()=>addresses),{code:'EACCES'});
  let lookups=0;
  assert.equal(await destination(name,async query=>{
    assert.equal(query,name+'.');
    return [++lookups===1?'1.1.1.1':'127.0.0.1'];
  }),'1.1.1.1');
  assert.equal(lookups,1);
});

async function fixture(t){
  const prefix='/'+randomBytes(24).toString('hex')+'/';
  const server=createServer();
  const close=attachRelay(server,prefix);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{close();server.close();server.closeAllConnections();});
  const host='127.0.0.1:'+server.address().port;
  return {origin:'http://'+host,url:'ws://'+host+prefix+'wisp/'};
}

test('relay requires the private session path, matching Host and exact Origin',async t=>{
  const {url,origin}=await fixture(t);
  for(const [to,options] of [[url,{}],[url,{origin:'https://example.com'}],
    [url,{origin,headers:{Host:'outside.example'}}],[url+'?',{origin:'null'}],
    [url+'elsewhere',{origin}],[url+'?extra=1',{origin}]]){
    const sock=new WebSocket(to,options);
    const [err]=await once(sock,'error');
    assert.match(err.message,/403/);
  }
});

test('Wisp rejects blocked TCP and UDP flows without disconnecting the session',async t=>{
  const {url,origin}=await fixture(t);
  const sock=new WebSocket(url,{origin});
  const [hello]=await once(sock,'message');
  assert.deepEqual([...hello.subarray(0,5)],[3,0,0,0,0]);
  assert.ok(hello.readUInt32LE(5)>0);
  for(const type of [1,2]){
    sock.send(Buffer.concat([Buffer.from([1,type,0,0,0,type,80,0]),Buffer.from('127.0.0.1')]));
    const [reply]=await once(sock,'message');
    assert.deepEqual([...reply],[4,type,0,0,0,0x48]);
  }
  sock.send(Buffer.of(1,2));
  await once(sock,'close');
});

test('a slow browser throttles a 32 MiB transfer without disconnecting other TCP streams',async()=>{
  const ws=new EventEmitter(),sockets=[],queued=[],seen=[0,0,0];
  ws.readyState=WebSocket.OPEN;
  ws.bufferedAmount=0;
  ws.terminate=()=>assert.fail('download closed the relay');
  ws.send=(packet,callback)=>{
    ws.bufferedAmount+=packet.length;
    queued.push(()=>{ws.bufferedAmount-=packet.length;callback();});
    if(packet[0]===2){
      const id=packet.readUInt32LE(1);
      assert.equal(packet[5],seen[id]++%256);
    }
  };
  // Only test streams, with no external connections or private address exception.
  relaySession(ws,(_,ready)=>{
    const count=sockets.length===0?512:2;
    function* chunks(){
      for(let i=0;i<count;i++)yield Buffer.alloc(65536,i%256);
    }
    const source=Readable.from(chunks(),{objectMode:false});
    sockets.push(source);
    queueMicrotask(ready);
    return source;
  });
  const open=id=>ws.emit('message',Buffer.concat([
    Buffer.from([1,id,0,0,0,1,187,1]),Buffer.from('1.1.1.1')]),true);
  open(1);
  await tick();
  assert.ok(sockets[0].isPaused());
  open(2);
  await tick();
  assert.ok(sockets[1].isPaused());
  let drains=0;
  while(queued.length){
    assert.ok(++drains<100);
    assert.ok(ws.bufferedAmount<=1024*1024+66000);
    for(const write of queued.splice(0))write();
    await tick();
  }
  assert.deepEqual(seen,[0,512,2]);
  ws.emit('close');
});

test('IPv6 outbound allows public unicast and blocks private/ULA/link-local/mapped ranges',async()=>{
  // Public unicast IPv6 literal & bracketed form + AAAA fallback
  assert.equal(await destination('2606:4700:4700::1111',()=>assert.fail('unexpected DNS')),'2606:4700:4700::1111');
  assert.equal(await destination('[2606:4700:4700::1111]',()=>assert.fail('unexpected DNS')),'2606:4700:4700::1111');
  assert.equal(await destination('ipv6.example.com',async()=>{throw Object.assign(Error('ENODATA'),{code:'ENODATA'});},async()=>['2606:4700:4700::1111']),'2606:4700:4700::1111');
  // Block loopback, ULA, link-local, multicast, unspecified, documentation, and IPv4-mapped IPv6
  for(const bad of ['::','::1','fc00::1','fd12:3456::1','fe80::1','ff02::1','::ffff:127.0.0.1','::ffff:1.1.1.1','2001:db8::1','[fd00::1]']){
    await assert.rejects(destination(bad,()=>assert.fail('unexpected DNS')),{code:'EACCES'});
  }
  await assert.rejects(destination('mixed.example.com',async()=>['2606:4700:4700::1111','fe80::1']),{code:'EACCES'});
});
