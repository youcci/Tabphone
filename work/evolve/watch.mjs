import {build} from 'esbuild';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('../app',import.meta.url)));
const guest=fs.readFileSync('../virtual-metal/build/device.tar').toString('base64');
const descriptor=fs.readFileSync('../virtual-metal/device.igdv').toString('base64');
const metal=fs.readFileSync('../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm').toString('base64');
const {outputFiles:[translator]}=await build({absWorkingDir:process.cwd(),entryPoints:['metal-worker.mjs'],bundle:true,format:'iife',write:false,minify:true});
const wasm=fs.readFileSync('../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm.wasm').toString('base64');
const mt=fs.readFileSync('../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm').toString('base64');
const {outputFiles:[core]}=await build({absWorkingDir:process.cwd(),entryPoints:['../Vetro/web/node/core-worker.mjs'],bundle:true,format:'esm',external:['node:*'],write:false,minify:true});
const bundle=await build({absWorkingDir:process.cwd(),entryPoints:['worker.mjs'],plugins:[{
  name:'measure',
  setup(b){
    b.onLoad({filter:/virtual-metal\.mjs$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace('const [a,b,d,e,f]=input;', "const [a,b,d,e,f]=input; if(sel!==0x107)this.log('call '+this.id+' '+sel+' '+(sel===0x105?get(view(body),0):'')+' '+this.blocks.size);")}));

    b.onLoad({filter:/metal-commands\.mjs$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace('const signals=new Map()', "this.log('ops '+this.memory.id+' '+ops.map(o=>o[0]).join(',').slice(0,480));const signals=new Map()").replace("const v=view(bytes),op=u32(v,0),id=u64(v,16);", "const v=view(bytes),op=u32(v,0),id=u64(v,16);if([514,519,520,521,523].includes(op))this.log('resource '+this.memory.id+' '+op+' '+Array.from({length:Math.min(32,bytes.length/4-4)},(_,i)=>u32(v,16+i*4)).join(','));").replace('for(const [op,v] of ops){',"for(const [op,v] of ops){if(op===1)this.log('pass '+Array.from({length:Math.min(85,v.byteLength/4)},(_,i)=>u32(v,4*i)).join(','));")}));
    b.onLoad({filter:/metal-pipeline\.mjs$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace('const fixed=vs===', "cmd.log('pipeline '+cmd.memory.id+' '+label+' descriptor '+[68,76,84,92,96,100,104,108,112,128].map(p=>u32(v,p)).join(','));const fixed=vs===")}));
    b.onLoad({filter:/worker\.mjs$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace('guest(priorities.join',"guest(\"(sleep 115; while true; do echo WATCH; cat /proc/uptime; grep -E 'MemAvailable|SwapFree' /proc/meminfo; ps -eLo pid,tid,ni,stat,time,wchan:25,comm | awk '$1==$2&&($7~/SpringBoard|launchd|backboardd|metal-link|runningboardd/||$3<0)||$2==211||$2==212'|head -14; sleep 25; done) &\");guest(priorities.join").replace("throw Error('The system compositor needs an unsupported Metal pipeline. Turn off Experimental Metal to boot.');","void 0;")}));
  }
}],bundle:true,format:'iife',define:{'import.meta.url':'self.location.href'},external:['node:*'],write:false, minify:true});
const worker=Buffer.from(bundle.outputFiles[0].contents).toString('base64');
const {outputFiles:[ui]}=await build({absWorkingDir:process.cwd(),entryPoints:['ui.js'],plugins:[{name:'capture',setup(b){b.onLoad({filter:/ui\.js$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace('function append(str) {', "function append(str) { console.log('TRACE '+str);")}))}}],bundle:true,format:'iife',write:false});
const html=fs.readFileSync('index.html','utf8').replace('__WASM__',wasm).replace('__THREADS__',mt).replace('__CORE__',Buffer.from(core.contents).toString('base64')).replace('__WORKER__',worker)
    .replace('__METAL_DEVICE__',guest).replace('__METAL_DESCRIPTOR__',descriptor)
    .replace('__METAL_WASM__',metal).replace('__METAL_WORKER__',Buffer.from(translator.contents).toString('base64'))
    .replace('__UI__',()=>ui.text).replace('__CSS__',()=>fs.readFileSync('ui.css','utf8'));
fs.writeFileSync(process.argv[2]||'../Tabphone.html',html);
