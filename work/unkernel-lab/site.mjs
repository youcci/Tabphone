// SPDX-License-Identifier: AGPL-3.0-only
// Only the same public runtime files served by the lab. Never walk inputs,
// scratch files or the build tree. Require an empty, fresh destination.
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {bundle,headers} from './server.mjs';

export async function siteFiles(options){
  if(['1','steps'].includes(process.env.LAB_BOOT_WAITS))throw Error('Boot wait tracing is for local tests only');
  if(process.env.LAB_HOME_CPU!==undefined)throw Error('SpringBoard affinity tests are local only');
  if(['sched','near-sched','reasons'].includes(process.env.LAB_ENGINE))throw Error('Guest scheduling traces are for local tests only');
  if(process.env.LAB_LIBRARIES==='1')throw Error('Private component map is for local profiling only');
  if(process.env.LAB_SWEEP==='1')throw Error('Motion policy sweeps are for local tests only');
  if(process.env.LAB_START_WATCH==='1')throw Error('Guest task sampling is for local tests only');
  const {assets}=await bundle(options);
  const files=new Map();
  for(const [name,bytes] of assets){
    if(name&&!/^[a-z0-9-]+(?:\.js)?$/.test(name))throw Error('Unexpected public path');
    files.set(name||'index.html',bytes);
  }
  const notices=['astc/NOTICE','astc/LICENSE','vendor/LICENSE','vendor/LICENSE-MIT',
    'vendor/THIRD-PARTY.md','../Vetro/LICENSE','../virtual-metal/NOTICE.md',
    '../virtual-metal/COPYING','../metal-bridge/NOTICE.md','../metal-bridge/LICENSE-GPL-3.0'];
  files.set('NOTICES.txt',notices.map(path=>path+'\n\n'+readFileSync(new URL(path,import.meta.url),'utf8')).join('\n\n'));
  files.set('_headers','/*\n'+Object.entries(headers).map(([k,v])=>'  '+k+': '+v+'\n').join(''));
  return files;
}
export async function exportSite(directory){
  const files=await siteFiles();
  mkdirSync(directory);
  for(const [name,bytes] of files)writeFileSync(join(directory,name),bytes,{flag:'wx'});
  return Array.from(files.keys());
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  if(process.argv.length!==3)throw Error('Usage: node site.mjs <new output directory>');
  console.log((await exportSite(resolve(process.argv[2]))).join('\n'));
}
