// SPDX-License-Identifier: AGPL-3.0-only
import {build} from 'esbuild';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {assets,optionalAssets} from './host.mjs';

if(process.argv.length!==3)throw Error('Usage: node relay/build.mjs <new folder>');
// Use the accelerated system configuration. Do not inherit lab diagnostics
// or private build settings from a shell running other experiments.
for(const key of Object.keys(process.env))if(key.startsWith('LAB_'))delete process.env[key];
Object.assign(process.env,{
  LAB_GUEST_VERSION:'0.3.1', LAB_SYSTEM_MIB:'3840', LAB_CLOCK_DIVISOR:'1', LAB_FAST:'1',
  LAB_TELEMETRY:'1', LAB_ASYNC:'1', LAB_READ_AHEAD:'1', LAB_POOL:'1',
  LAB_REFRESH_HZ:'60', LAB_SHARE:'1', LAB_MODULE_KIB:'16384', LAB_SCALAR:'1',
  LAB_WORDS:'1', LAB_TIMELINE:'1', LAB_BATCH:'1', LAB_CPUS:'16',
  LAB_JIT_BUDGET:'262144', LAB_SCANOUT:'1', LAB_RECOVER:'1', LAB_STAMPS:'1',
  LAB_CATCHUP:'1', LAB_FOREGROUND:'1', LAB_FORK_SAFE:'1', LAB_YCBCR:'1', LAB_PANEL_MS:'45000',
  LAB_ENGINE:'v31', LAB_IKERNEL_V29:'0', LAB_IKERNEL_V30:'0', LAB_IKERNEL_V31:'1', LAB_LEAN:'1', LAB_JETSAM:'1', LAB_KIT_V28:'1', LAB_VERSION:'v31', LAB_ROWS:'1', LAB_COMPLETIONS:'1',
  LAB_DIRECT_RAM:'1', LAB_WEBCODECS_VIDEO:'1', LAB_BOOT_MANIFEST:'1',
  LAB_ADAPTIVE_IO:'1', LAB_IO_POOL:'1', LAB_IO_WORKERS:'4', LAB_IO_DEMAND_FIRST:'0',
  LAB_GPU_RESIDENT:'1', LAB_ADAPTIVE_HOST:'1', LAB_OPFS_CKPT:'1', LAB_SNAPSHOT_ONECOPY:'1', LAB_OPFS_OVERLAY:'1',
  LAB_ASYNC_JIT:'1', LAB_SUPER_MERGE:'1', LAB_PROACTIVE_CLUSTER:'0',
  LAB_OFFTHREAD_WARM:'1', LAB_BOOT_SUPER_MS:'4', LAB_POST_SUPER_MS:'0', LAB_POST_HI_CONC:'8', LAB_SKIP_ASYNC_WARM:'0',
  LAB_LIVE_SUPERPACK:'0', LAB_LIVE_SUPERPACK_N:'16', LAB_LIVE_SUPERPACK_STABLE_MS:'750',
  LAB_LIVE_PACK_GRACE_MS:'2500', LAB_LIVE_PACK_QUIET_MS:'200', LAB_LIVE_PACK_PACE_MS:'40',
  LAB_TURBOFAN_PRETIER:'1', LAB_TURBOFAN_CALLS:'12000', LAB_TURBOFAN_BUDGET_MS:'4', LAB_TURBOFAN_PACE_MS:'4',
  LAB_TF_BEFORE_INSTALL:'0', LAB_TF_INSTALL_CAP_MS:'50', LAB_TF_FRESH_CAP_MS:'50',
  LAB_TF_ACTIVE_TIERUP:'0', LAB_TF_ACTIVE_BUDGET_MS:'3', LAB_TF_ACTIVE_PACE_MS:'8',
  LAB_TF_UI_WAIT:'0', LAB_TF_UI_CAP_MS:'20', LAB_TF_UI_CALLS:'3000', LAB_TF_UI_SLICE_MS:'4',
  LAB_MODULE_COLORING:'0', LAB_MODULE_COLOR_MOD:'64', LAB_MODULE_COLOR_MAX_MERGE:'4', LAB_MODULE_COLOR_UI_ONLY:'0',
  LAB_BG_BOOT_SKIP_COMPILE:'0',
  LAB_JIT_FG_PRIO:'0', LAB_OPFS_FG_DEFER:'0',
  LAB_JIT_DEDUP:'1',
  LAB_INPUT_COALESCE_MS:'8', LAB_REVERSAL_FLUSH:'1', LAB_TOUCH_PHASE_STEER:'0', LAB_INSTANT_REENTER:'1',
  LAB_DIRECT_PRESENT_FAST:'0', LAB_METAL_BATCH_FENCES:'0', LAB_METAL_FAST_SHADOW:'0', LAB_METAL_OVERDRAW_CULL:'0', LAB_METAL_TIMING:'0',
  LAB_FAST_DISPLAY_WAKE:'1', LAB_ASYNC_PIPELINE:'1', LAB_VSYNC_PRESENT:'0',
  LAB_EVENT_YIELD:'0', LAB_OFFVCPU_EMIT:'1',
  LAB_ASYNC_JIT_MIN:'480', LAB_ASYNC_JIT_TOUCH_MIN:'480', LAB_JIT_WORKERS:'0',
  LAB_LO_TOUCH_PAUSE:'0', LAB_SUPER_BACKPRESSURE:'0',
  LAB_OPFS_SHADERS:'1', LAB_OPFS_PIPELINES:'1', LAB_OPFS_JIT:'1', LAB_OPFS_JIT_PROFILE:'0', LAB_JIT_SEED_MIGRATE:'1',
  LAB_TOUCH_SCHED:'1', LAB_RENDERBOX:'0', LAB_AUDIO:'1',
  LAB_CA_ASYNC:'1', LAB_FRAME_PACING:'0', LAB_LOG_FRAMES:'0',
  LAB_JIT_BOOT_THRESH:'262144', LAB_JIT_UI_AT_PANEL:'0',
  LAB_JIT_UI_THRESH:'262144', LAB_JIT_IDLE_THRESH:'262144',
  LAB_PAGE_HEAT_THRESH:'1', LAB_BG_YIELD_US:'4000',
  LAB_JIT_WAKE:'1', LAB_TOUCH_YIELD_US:'20000', LAB_ANIM_YIELD_US:'20000',
  LAB_CPU0_YIELD_US:'500', LAB_CPU0_IDLE_YIELD_US:'4000',
  LAB_OPFS_CACHE:'0', LAB_IO_HYBRID:'0',
});
const {siteFiles}=await import('../site.mjs');
const files=await siteFiles({relay:true});
if(new TextDecoder().decode(files.get('worker.js')).includes('def public_data_files('))
  throw Error('The relay site must exclude the legacy IPA adapter');
const root=resolve(process.argv[2]);
const dir=join(root,'browser');
mkdirSync(root);
mkdirSync(dir);
// The locally built Rust components can contain absolute file!() strings.
// In the exported copies only, redact their build roots at the same byte
// length so every source location still points to a valid diagnostic string.
function exportBytes(name,data){
  if(!['compiler','astc','ikernel-system','lz4','jit-emitter'].includes(name))return data;
  const copy=Buffer.from(data);
  for(const [root,tail] of [[fileURLToPath(new URL('../../',import.meta.url)),'Vetro/crates/'],
    [fileURLToPath(new URL('../../',import.meta.url)),'metal-bridge/'],
    [homedir()+'/','.cargo/'],[homedir()+'/','.rustup/']]){
    const marker=Buffer.from(root+tail);
    const width=Buffer.byteLength(root);
    if(width<3)continue;
    for(let i=copy.indexOf(marker);i!==-1;i=copy.indexOf(marker,i+marker.length)){
      copy.fill(95,i+1,i+width-1);
    }
  }
  if(name!=='ikernel-system'&&!WebAssembly.validate(copy))throw Error('Invalid '+name);
  return copy;
}
for(const name of assets){
  const data=files.get(name);
  if(!data)throw Error('Missing asset '+name);
  writeFileSync(join(dir,name),exportBytes(name,data));
}
for(const name of optionalAssets){
  const data=files.get(name);
  if(data)writeFileSync(join(dir,name),exportBytes(name,data));
}
await build({
  entryPoints:[fileURLToPath(new URL('./launch.mjs',import.meta.url))],
  outfile:join(root,'start.cjs'),platform:'node',bundle:true,format:'cjs',target:'node22',
  define:{'process.env.WS_NO_BUFFER_UTIL':'true','process.env.WS_NO_UTF_8_VALIDATE':'true'}
});
const licenses=['ipaddr.js','ws'].map(name=>name+'\n\n'+
  readFileSync(new URL('./node_modules/'+name+'/LICENSE',import.meta.url),'utf8'));
writeFileSync(join(root,'RELAY-LICENSES.txt'),licenses.join('\n\n'));
writeFileSync(join(root,'README.md'),readFileSync(new URL('./README.md',import.meta.url)));
writeFileSync(join(root,'Open Tabphone Internet.command'),`#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
exec node start.cjs --open "$@"
`,{mode:0o755});
