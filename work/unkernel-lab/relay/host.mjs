// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {attachRelay} from './outbound.mjs';

// No directory walking. Neither the relay nor the HTTP server needs a path
// to the visitor's disks, IPAs, browser profile or guest storage.
export const assets=['index.html','ui.js','worker.js','web-cpu-entry.js','io-worker.js',
  'ckpt-worker.js','jit-worker.js','audio-worklet.js','ikernel-system',
  'unkernel-system','kwbox','probe','astc','lz4','kit','record','compiler','NOTICES.txt'];

export async function privateSite(dir){
  const files=new Map(assets.map(name=>[name,readFileSync(join(dir,name))]));
  const prefix='/'+randomBytes(24).toString('hex')+'/';
  const server=createServer((req,res)=>{
    const host='127.0.0.1:'+server.address().port;
    const name=req.url.slice(prefix.length)||'index.html';
    if(req.method!=='GET'||req.headers.host!==host||!req.url.startsWith(prefix)||!files.has(name)){
      res.writeHead(404);res.end();return;
    }
    res.writeHead(200,{
      'Content-Type':name.endsWith('.html')?'text/html; charset=utf-8':name.endsWith('.js')?'text/javascript':
        name.endsWith('.txt')?'text/plain; charset=utf-8':'application/octet-stream',
      'Cross-Origin-Opener-Policy':'same-origin',
      'Cross-Origin-Embedder-Policy':'require-corp',
      'Cross-Origin-Resource-Policy':'same-origin',
      'Referrer-Policy':'no-referrer',
      'X-Content-Type-Options':'nosniff',
      'Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'self'; connect-src 'self' ws://"+host+"; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
    });
    res.end(files.get(name));
  });
  const detach=attachRelay(server,prefix);
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  return {server,url:'http://127.0.0.1:'+server.address().port+prefix,
    close(){detach();server.close();server.closeAllConnections();}};
}
