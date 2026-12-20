// SPDX-License-Identifier: AGPL-3.0-only
// Private Wisp v1 endpoint for the browser's unkernel backend. Only CONNECT,
// DATA, CONTINUE and CLOSE. The relay never accepts inbound guest sockets.
import {isIPv4,isIPv6,createConnection} from 'node:net';
import {createSocket} from 'node:dgram';
import {networkInterfaces} from 'node:os';
import {resolve4,resolve6} from 'node:dns/promises';
import {WebSocketServer,WebSocket} from 'ws';
import ipaddr from 'ipaddr.js';

const WINDOW=32,MAX_FLOWS=192,MAX_QUEUE=8*1024*1024;
const PAUSE_AT=1024*1024,RESUME_AT=256*1024;
const blocked=()=>Object.assign(Error('Destination unavailable'),{code:'EACCES'});

function isPublicUnicast(ip,own){
  if(!isIPv4(ip)&&!isIPv6(ip))return false;
  if(ip.includes('%'))return false;
  let parsed;
  try{parsed=ipaddr.parse(ip);}catch{return false;}
  // Reject IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1), ULA, link-local, loopback, multicast, etc.
  if(parsed.kind()==='ipv6'&&parsed.isIPv4MappedAddress())return false;
  if(parsed.range()!=='unicast')return false;
  const norm=parsed.toNormalizedString();
  if(own.has(ip)||own.has(norm))return false;
  return true;
}

// Validate the address actually dialed (IPv4 or public unicast IPv6). A subsequent
// DNS change cannot redirect an approved name into a private, loopback, ULA, or link-local network.
export async function destination(host,resolve=resolve4,resolveV6=null){
  const raw=typeof host==='string'&&host.startsWith('[')&&host.endsWith(']')?host.slice(1,-1):host;
  let addresses;
  if(isIPv4(raw)||isIPv6(raw))addresses=[raw];
  else{
    if(raw.length>253||!/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]+)$/i.test(raw)||
       /\.(localhost|local|internal|home\.arpa|onion|invalid|test)$/i.test(raw))throw blocked();
    try{
      addresses=await resolve(raw+'.');
    }catch(err){
      // Fall back to AAAA only when using default resolver or explicit resolveV6.
      const v6fn=resolveV6||(resolve===resolve4?resolve6:null);
      if(!v6fn)throw err;
      addresses=await v6fn(raw+'.');
    }
  }
  const own=new Set();
  for(const iface of Object.values(networkInterfaces()).flat()){
    if(!iface?.address)continue;
    own.add(iface.address);
    try{own.add(ipaddr.parse(iface.address.split('%')[0]).toNormalizedString());}catch{}
  }
  if(!addresses.length||addresses.some(ip=>!isPublicUnicast(ip,own)))
    throw blocked();
  return addresses[0];
}

function packet(type,id,payload){
  const buf=Buffer.allocUnsafe(5+payload.length);
  buf[0]=type;
  buf.writeUInt32LE(id,1);
  buf.set(payload,5);
  return buf;
}

// A fast download can outrun the browser during guest work. Stop reading
// TCP before hitting the session limit. TCP then slows the remote sender.
// Datagram flows are lossy by design and cannot be backpressured this way.
export function relaySession(ws,dialTCP=createConnection){
  const flows=new Map();
  let bytes=0,stopped=false,paused=false,started=0,windowStart=Date.now();
  function written(err){
    if(stopped)return;
    if(err)return ws.terminate();
    if(paused&&ws.bufferedAmount<=RESUME_AT){
      paused=false;
      for(const f of flows.values())if(!f.udp&&f.ready)f.socket.resume();
    }
  }
  function send(type,id,payload){
    if(stopped||ws.readyState!==WebSocket.OPEN)return;
    if(ws.bufferedAmount>MAX_QUEUE){ws.terminate();return;}
    ws.send(packet(type,id,payload),written);
    if(!paused&&ws.bufferedAmount>=PAUSE_AT){
      paused=true;
      for(const f of flows.values())if(!f.udp&&f.ready)f.socket.pause();
    }
  }
  function credit(id,n){
    const payload=Buffer.allocUnsafe(4);
    payload.writeUInt32LE(n);
    send(3,id,payload);
  }
  function close(f,reason){
    if(flows.get(f.id)!==f)return;
    flows.delete(f.id);
    clearTimeout(f.timer);
    bytes-=f.bytes;
    f.queue.length=0;
    if(f.socket){
      if(f.udp){try{f.socket.close();}catch{}}
      else f.socket.destroy();
    }
    if(reason)send(4,f.id,[reason]);
  }
  function shutdown(){
    stopped=true;
    for(const f of flows.values())close(f);
  }
  function write(f,data){
    const sent=err=>{
      if(!flows.has(f.id)||flows.get(f.id)!==f)return;
      if(err){close(f,3);return;}
      f.bytes-=data.length;
      bytes-=data.length;
      f.pending--;
      if(!f.udp)credit(f.id,Math.max(0,WINDOW-f.pending));
    };
    if(f.udp)f.socket.send(data,sent);
    else f.socket.write(data,sent);
  }
  function receive(f,data){
    if(flows.get(f.id)!==f)return;
    if(f.udp&&paused)return;
    for(let i=0;i<data.length;i+=65536)send(2,f.id,data.subarray(i,i+65536));
    if(!data.length)send(2,f.id,data);
  }
  async function connect(f,host,port){
    const address=await destination(host);
    if(flows.get(f.id)!==f)return;
    const ready=()=>{
      if(flows.get(f.id)!==f)return;
      clearTimeout(f.timer);
      f.ready=true;
      if(paused&&!f.udp)f.socket.pause();
      for(const data of f.queue.splice(0))write(f,data);
    };
    const error=err=>close(f,err.code==='ECONNREFUSED'?0x44:3);
    const v6=isIPv6(address);
    if(f.udp){
      f.socket=createSocket(v6?'udp6':'udp4');
      f.socket.on('error',error).on('message',data=>receive(f,data));
      f.socket.connect(port,address,ready);
    }else{
      f.socket=dialTCP({host:address,port,family:v6?6:4,noDelay:true},ready);
      f.socket.on('error',error).on('data',data=>receive(f,data))
        .on('end',()=>close(f,2)).on('close',()=>close(f,2));
    }
  }
  ws.on('error',shutdown).on('close',shutdown);
  ws.on('message',(buf,binary)=>{
    if(stopped)return;
    if(!binary||buf.length<5)return ws.terminate();
    const id=buf.readUInt32LE(1),kind=buf[0],flow=flows.get(id);
    if(!id)return ws.terminate();
    if(kind===1){
      if(flow||buf.length<9||buf.length>262||![1,2].includes(buf[5]))return ws.terminate();
      if(Date.now()-windowStart>10000){windowStart=Date.now();started=0;}
      if(flows.size>=MAX_FLOWS||++started>384)return send(4,id,[0x49]);
      const port=buf.readUInt16LE(6);
      if(!port)return send(4,id,[0x41]);
      const f={id,udp:buf[5]===2,bytes:0,pending:0,queue:[],ready:false};
      flows.set(id,f);
      f.timer=setTimeout(()=>close(f,0x43),18000);
      connect(f,buf.toString('utf8',8).replace(/\.$/,''),port)
        .catch(err=>close(f,err.code==='EACCES'?0x48:0x42));
    }else if(kind===4){
      if(flow)close(flow);
    }else if(kind===2){
      if(!flow)return; // A write can race a close in the opposite direction.
      const data=buf.subarray(5);
      if(bytes+data.length>MAX_QUEUE||flow.pending>=128||flow.udp&&data.length>65507){
        if(!flow.udp)close(flow,0x49);
        return;
      }
      bytes+=data.length;
      flow.bytes+=data.length;
      flow.pending++;
      if(flow.ready)write(flow,data);
      else flow.queue.push(data);
    }else ws.terminate();
  });
  credit(0,WINDOW);
}

export function attachRelay(server,prefix){
  const wss=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:65541});
  server.on('upgrade',(req,socket,head)=>{
    const host='127.0.0.1:'+server.address().port;
    if(req.method!=='GET'||req.headers.host!==host||req.headers.origin!=='http://'+host||
       req.url!==prefix+'wisp/'||req.socket.remoteAddress!=='127.0.0.1'||wss.clients.size>=2){
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req,socket,head,ws=>relaySession(ws));
  });
  return ()=>{
    for(const ws of wss.clients)ws.terminate();
    wss.close();
  };
}
