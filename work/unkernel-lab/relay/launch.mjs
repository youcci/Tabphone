// SPDX-License-Identifier: AGPL-3.0-only
// Bundled as start.cjs for distribution with the static site.
import {privateSite} from './host.mjs';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
privateSite(join(__dirname,'browser')).then(site=>{
  if(process.argv.includes('--check')){
    site.close();
    console.log('Tabphone website and private relay ready.');
    return;
  }
  console.log('Tabphone Internet\n'+site.url+'\nKeep this link private. Press Control-C to close the relay.');
  if(process.argv.includes('--open')&&process.platform==='darwin')
    spawn('/usr/bin/open',['-a','Google Chrome',site.url],{stdio:'ignore'});
  process.once('SIGINT',()=>site.close());
  process.once('SIGTERM',()=>site.close());
});
