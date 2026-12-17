import http from 'node:http';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
const html=fs.readFileSync('stretch/smooth.html');
for(const suite of ['atomics','blend','matrix','tint','merge']){
  const server=http.createServer((req,res)=>{
    if(req.url!=='/'){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/html','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cache-Control':'no-store'});
    res.end(html);server.close();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const child=spawn(process.execPath,['app/check-'+suite+'.mjs','http://127.0.0.1:'+server.address().port+'/'],{stdio:'inherit'});
  const code=await new Promise(resolve=>child.once('exit',resolve));
  server.close();
  if(code!==0)throw Error('Failed '+suite);
}
