// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {attachRelay} from './outbound.mjs';
import {secondaryTraceListener,compilerTraceListener} from '../frame-trace.mjs';
import {fullVmRequired} from '../host-scaling.mjs';

// No directory walking. Neither the relay nor the HTTP server needs a path
// to the visitor's disks, IPAs, browser profile or guest storage.
export const assets=['index.html','ui.js','worker.js','web-cpu-entry.js','io-worker.js',
  'ckpt-worker.js','jit-worker.js','audio-worklet.js','ikernel-system',
  'unkernel-system','kwbox','probe','astc','lz4','kit','record','compiler','NOTICES.txt'];
export const optionalAssets=['jit-emitter'];

export async function privateSite(dir,opts){
  const files=new Map(assets.map(name=>[name,readFileSync(join(dir,name))]));
  for(const name of optionalAssets){
    const p=join(dir,name);
    if(existsSync(p))files.set(name,readFileSync(p));
  }
  return listen(files,opts,true);
}

// For diagnostics on a lab bundle, serve only its in-memory assets, with
// the same isolation as the package and no outbound relay.
export async function tracedLabSite(bundle){
  const files=new Map(bundle);
  files.set('index.html',files.get(''));
  files.delete('');
  return listen(files,{port:0,frameTrace:true},false);
}

async function listen(files,opts,relay){
  // OPFS is scoped to the origin (including the port), not the capability path.
  const requested=opts?.port??process.env.TABPHONE_PORT??41926;
  if(!/^\d+$/.test(String(requested))||Number(requested)>65535)
    throw RangeError('TABPHONE_PORT must be an integer from 0 to 65535');
  // Nested CPU worker scripts bypass Playwright's page routes. Install the
  // observer after the existing entry listener, without changing its URL.
  const trace=opts?.frameTrace??(process.env.LAB_FRAME_TRACE==='1');
  if(trace){
    files.set('web-cpu-entry.js',Buffer.concat([files.get('web-cpu-entry.js'),Buffer.from(secondaryTraceListener())]));
    if(files.has('jit-worker.js'))files.set('jit-worker.js',Buffer.concat([files.get('jit-worker.js'),Buffer.from(compilerTraceListener())]));
  }
  const flags=(trace?"window.LAB_FRAME_TRACE='1';\n":'')+
    (fullVmRequired(process.env)?"window.LAB_ENFORCE_FULL_VM='1';\n":'');
  if(flags)files.set('ui.js',Buffer.concat([Buffer.from(flags),files.get('ui.js')]));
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
  let port=Number(requested);
  for(let attempt=1;;attempt++){
    try{
      server.listen(port,'127.0.0.1');
      await once(server,'listening');
      break;
    }catch(error){
      if(error.code!=='EADDRINUSE'||!port)throw error;
      port=attempt<32&&port<65535?port+1:0;
    }
  }
  const detach=relay?attachRelay(server,prefix):null;
  return {server,url:'http://127.0.0.1:'+server.address().port+prefix,
    close(){detach?.();server.close();server.closeAllConnections();}};
}
