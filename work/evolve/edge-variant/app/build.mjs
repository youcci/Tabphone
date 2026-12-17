import {build} from 'esbuild';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const guest=fs.readFileSync('../virtual-metal/build/device.tar').toString('base64');
const descriptor=fs.readFileSync('../virtual-metal/device.igdv').toString('base64');
const metal=fs.readFileSync('../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm').toString('base64');
const {outputFiles:[translator]}=await build({absWorkingDir:process.cwd(),entryPoints:['metal-worker.mjs'],bundle:true,format:'iife',write:false,minify:true});
const wasm=fs.readFileSync('../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm.wasm').toString('base64');
const mt=fs.readFileSync('../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm').toString('base64');
const {outputFiles:[core]}=await build({absWorkingDir:process.cwd(),entryPoints:['../Vetro/web/node/core-worker.mjs'],bundle:true,format:'esm',external:['node:*'],write:false,minify:true});
const bundle=await build({absWorkingDir:process.cwd(),entryPoints:['worker.mjs'],bundle:true,format:'iife',define:{'import.meta.url':'self.location.href'},external:['node:*'],write:false, minify:true});
const worker=Buffer.from(bundle.outputFiles[0].contents).toString('base64');
const {outputFiles:[ui]}=await build({absWorkingDir:process.cwd(),entryPoints:['ui.js'],bundle:true,format:'iife',write:false});
const html=fs.readFileSync('index.html','utf8').replace('__WASM__',wasm).replace('__THREADS__',mt).replace('__CORE__',Buffer.from(core.contents).toString('base64')).replace('__WORKER__',worker)
    .replace('__METAL_DEVICE__',guest).replace('__METAL_DESCRIPTOR__',descriptor)
    .replace('__METAL_WASM__',metal).replace('__METAL_WORKER__',Buffer.from(translator.contents).toString('base64'))
    .replace('__UI__',()=>ui.text).replace('__CSS__',()=>fs.readFileSync('ui.css','utf8'));
fs.writeFileSync(process.argv[2]||'../Tabphone.html',html);
