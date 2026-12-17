import {build} from 'esbuild';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const wasm=fs.readFileSync('../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm.wasm').toString('base64');
const mt=fs.readFileSync('../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm').toString('base64');
const {outputFiles:[core]}=await build({absWorkingDir:process.cwd(),entryPoints:['../Vetro/web/node/core-worker.mjs'],bundle:true,format:'esm',external:['node:*'],write:false,minify:true});
const {outputFiles:[compute]}=await build({entryPoints:['compute.mjs'],bundle:true,format:'iife',write:false,minify:true});
const bundle=await build({absWorkingDir:process.cwd(),entryPoints:['worker.mjs'],bundle:true,format:'iife',define:{'import.meta.url':'self.location.href'},external:['node:*'],write:false, minify:true});
const worker=Buffer.from(bundle.outputFiles[0].contents).toString('base64');
const {outputFiles:[ui]}=await build({absWorkingDir:process.cwd(),entryPoints:['ui.js'],bundle:true,format:'iife',write:false});
const html=fs.readFileSync('index.html','utf8').replace('__WASM__',wasm).replace('__THREADS__',mt).replace('__CORE__',Buffer.from(core.contents).toString('base64')).replace('__WORKER__',worker).replace('__COMPUTE__',Buffer.from(compute.contents).toString('base64'))
    .replace('__UI__',()=>ui.text).replace('__CSS__',()=>fs.readFileSync('ui.css','utf8'));
fs.writeFileSync(process.argv[2]||'../Tabphone.html',html);
