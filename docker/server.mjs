// SPDX-License-Identifier: AGPL-3.0-only
// Production HTTP + Wisp v1 WebSocket relay server for Docker / Coolify deployments.
// Serves the prebuilt Tabphone v30 browser assets with mandatory COOP/COEP headers
// for SharedArrayBuffer + Wasm threads, plus optional dual-stack IPv4/IPv6 relay.
import {createServer} from 'node:http';
import {timingSafeEqual,createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {WebSocketServer,WebSocket} from 'ws';
import {assets,optionalAssets} from '../work/unkernel-lab/relay/host.mjs';
import {relaySession} from '../work/unkernel-lab/relay/outbound.mjs';

const PORT=Number(process.env.PORT||3000);
const HOST=process.env.HOST||'0.0.0.0';
const ASSETS_DIR=process.env.ASSETS_DIR||join(__dirname,'browser');
const ENABLE_RELAY=(process.env.ENABLE_RELAY??'true').toLowerCase()!=='false';
const MAX_CLIENTS=Math.max(1,Number(process.env.MAX_RELAY_CLIENTS||8));
const AUTH_USER=process.env.AUTH_USER||'tabphone';
const AUTH_PASSWORD=process.env.AUTH_PASSWORD||'';
const ACCESS_TOKEN=(process.env.ACCESS_TOKEN||'').replace(/^\/+|\/+$/g,'');
const PUBLIC_ORIGIN=(process.env.PUBLIC_ORIGIN||'').replace(/\/+$/,'');
const prefix=ACCESS_TOKEN?`/${ACCESS_TOKEN}/`:'/';

const files=new Map();
for(const name of assets){
  files.set(name,readFileSync(join(ASSETS_DIR,name)));
}
for(const name of optionalAssets){
  const p=join(ASSETS_DIR,name);
  if(existsSync(p))files.set(name,readFileSync(p));
}

function sha256Buf(s){
  return createHash('sha256').update(String(s)).digest();
}

function checkBasicAuth(req){
  if(!AUTH_PASSWORD)return true;
  const hdr=req.headers.authorization||'';
  if(!hdr.startsWith('Basic '))return false;
  let decoded='';
  try{decoded=Buffer.from(hdr.slice(6).trim(),'base64').toString('utf8');}catch{return false;}
  const idx=decoded.indexOf(':');
  if(idx<0)return false;
  const user=decoded.slice(0,idx),pass=decoded.slice(idx+1);
  return timingSafeEqual(sha256Buf(user),sha256Buf(AUTH_USER))&&
         timingSafeEqual(sha256Buf(pass),sha256Buf(AUTH_PASSWORD));
}

function requestOriginInfo(req){
  if(PUBLIC_ORIGIN){
    const u=new URL(PUBLIC_ORIGIN);
    return {
      proto:u.protocol.replace(':',''),
      host:u.host,
      origin:u.origin,
      wsScheme:u.protocol==='https:'?'wss':'ws',
    };
  }
  const xfProto=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim().toLowerCase();
  const proto=xfProto==='https'||xfProto==='http'?xfProto:'http';
  const xfHost=String(req.headers['x-forwarded-host']||'').split(',')[0].trim();
  const host=xfHost||String(req.headers.host||`127.0.0.1:${PORT}`).trim();
  return {
    proto,
    host,
    origin:`${proto}://${host}`,
    wsScheme:proto==='https'?'wss':'ws',
  };
}

function contentType(name){
  if(name.endsWith('.html'))return 'text/html; charset=utf-8';
  if(name.endsWith('.js'))return 'text/javascript; charset=utf-8';
  if(name.endsWith('.txt'))return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

const wss=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:65541});

const server=createServer((req,res)=>{
  const rawPath=(req.url||'/').split('?')[0];

  // Healthcheck for Coolify / Docker / load balancers (unauthenticated)
  if(req.method==='GET'&&rawPath==='/healthz'){
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({
      ok:true,
      release:'Tabphone-v30',
      relay:ENABLE_RELAY,
      clients:wss.clients.size,
      maxClients:MAX_CLIENTS,
    }));
    return;
  }

  if(!checkBasicAuth(req)){
    res.writeHead(401,{
      'WWW-Authenticate':'Basic realm="Tabphone"',
      'Cache-Control':'no-store',
    });
    res.end('Authentication required');
    return;
  }

  // Redirect bare /<ACCESS_TOKEN> -> /<ACCESS_TOKEN>/ so relative asset URLs resolve cleanly
  if(ACCESS_TOKEN&&req.method==='GET'&&rawPath===`/${ACCESS_TOKEN}`){
    res.writeHead(302,{Location:prefix,'Cache-Control':'no-store'});
    res.end();
    return;
  }

  if((req.method!=='GET'&&req.method!=='HEAD')||!rawPath.startsWith(prefix)){
    res.writeHead(404,{'Cache-Control':'no-store'});
    res.end();
    return;
  }

  const name=rawPath.slice(prefix.length)||'index.html';
  if(!files.has(name)){
    res.writeHead(404,{'Cache-Control':'no-store'});
    res.end();
    return;
  }

  const info=requestOriginInfo(req);
  const wsConnect=ENABLE_RELAY?` ${info.wsScheme}://${info.host}`:'';
  const headers={
    'Content-Type':contentType(name),
    'Cross-Origin-Opener-Policy':'same-origin',
    'Cross-Origin-Embedder-Policy':'require-corp',
    'Cross-Origin-Resource-Policy':'same-origin',
    'Referrer-Policy':'no-referrer',
    'X-Content-Type-Options':'nosniff',
    'Cache-Control':name==='index.html'?'no-store':'public, max-age=300',
    'Content-Security-Policy':`default-src 'self'; connect-src 'self'${wsConnect}; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`,
  };
  const body=files.get(name);
  headers['Content-Length']=String(body.byteLength);
  res.writeHead(200,headers);
  if(req.method==='HEAD'){res.end();return;}
  res.end(body);
});

server.on('upgrade',(req,socket,head)=>{
  const rawPath=(req.url||'/').split('?')[0];
  const info=requestOriginInfo(req);
  const origin=String(req.headers.origin||'').trim();
  const originAllowed=origin===info.origin||
    (!PUBLIC_ORIGIN&&(origin===`https://${info.host}`||origin===`http://${info.host}`));

  if(!ENABLE_RELAY||req.method!=='GET'||rawPath!==`${prefix}wisp/`||
     !checkBasicAuth(req)||!originAllowed||wss.clients.size>=MAX_CLIENTS){
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }

  wss.handleUpgrade(req,socket,head,ws=>{
    // Keepalive ping prevents Traefik/Cloudflare/Nginx 60s idle proxy timeouts.
    const pingTimer=setInterval(()=>{
      if(ws.readyState===WebSocket.OPEN)ws.ping();
    },25000);
    ws.once('close',()=>clearInterval(pingTimer));
    relaySession(ws);
  });
});

server.listen(PORT,HOST,()=>{
  const authMode=AUTH_PASSWORD&&ACCESS_TOKEN?'Basic Auth + Access Token':
    AUTH_PASSWORD?'HTTP Basic Auth':ACCESS_TOKEN?'Access Token URL':'NONE (protect via Coolify Basic Auth or set AUTH_PASSWORD / ACCESS_TOKEN!)';
  console.log(`Tabphone v29 Docker server listening on http://${HOST}:${PORT}${prefix}`);
  console.log(`  Relay: ${ENABLE_RELAY?`enabled (max ${MAX_CLIENTS} clients, dual-stack IPv4+IPv6)`:'disabled (offline-only)'}`);
  console.log(`  Auth:  ${authMode}`);
  if(ENABLE_RELAY&&!AUTH_PASSWORD&&!ACCESS_TOKEN){
    console.warn('  WARNING: Relay is enabled without built-in AUTH_PASSWORD or ACCESS_TOKEN. Protect this domain in Coolify (Basic Auth / Cloudflare Access) or set AUTH_PASSWORD / ACCESS_TOKEN.');
  }
});

function shutdown(){
  for(const ws of wss.clients)ws.terminate();
  wss.close();
  server.close(()=>process.exit(0));
  setTimeout(()=>process.exit(0),3000).unref();
}
process.once('SIGINT',shutdown);
process.once('SIGTERM',shutdown);
