// SPDX-License-Identifier: AGPL-3.0-only
// Test-only server reading a standalone export, including its isolation policy.
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';

export async function staticOrigin(folder,expected){
  const dir=resolve(folder);
  const files=readdirSync(dir);
  for(const entry of files)assert.ok(statSync(resolve(dir,entry)).isFile());
  assert.ok(!files.some(s=>s==='Image'||s.endsWith('.img')));
  if(expected)for(const [key,asset] of expected){
    assert.ok(Buffer.from(asset).equals(readFileSync(resolve(dir,key||'index.html'))),'Export differs from build for '+key);
  }
  const headers={};
  for(const line of readFileSync(resolve(dir,'_headers'),'utf8').trim().split('\n').slice(1)){
    const colon=line.indexOf(':');
    assert.ok(colon>2);
    headers[line.slice(0,colon).trim()]=line.slice(colon+1).trim();
  }
  const requests=[];
  const server=createServer((req,res)=>{
    const name=req.url.slice(5)||'index.html';
    if(req.method!=='GET'||!req.url.startsWith('/lab/')||!files.includes(name)){
      res.writeHead(404);res.end();return;
    }
    requests.push(name);
    res.writeHead(200,{...headers,'Content-Type':name.endsWith('.js')?'application/javascript':name.endsWith('.html')?'text/html':'application/octet-stream'});
    res.end(readFileSync(resolve(dir,name)));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const url='http://127.0.0.1:'+server.address().port+'/lab/';
  return {server,url,requests};
}
