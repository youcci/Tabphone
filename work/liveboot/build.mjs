import {build} from 'esbuild';
import fs from 'node:fs';
const hook=fs.readFileSync('liveboot/hook','utf8');
const worker=await build({stdin:{resolveDir:process.cwd()+'/app',contents:fs.readFileSync('app/worker.mjs','utf8')+'\n'+hook},bundle:true,format:'iife',define:{'import.meta.url':'self.location.href'},external:['node:*'],write:false,minify:true});
const html=fs.readFileSync('Tabphone.html','utf8');
const marker=fs.readFileSync('app/index.html','utf8').split('__WORKER__')[0].slice(-28);
const i=html.indexOf(marker)+marker.length, end=html.indexOf('<',i);
if(i<marker.length||end-i<10000)throw Error('worker injection marker');
fs.writeFileSync('liveboot/Tabphone.html',html.slice(0,i)+Buffer.from(worker.outputFiles[0].contents).toString('base64')+html.slice(end));
