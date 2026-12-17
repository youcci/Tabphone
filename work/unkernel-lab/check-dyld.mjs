// SPDX-License-Identifier: AGPL-3.0-only
// Run a real iOS task_info caller in the short Foundation guest. Use the
// exported system kernel, since comparison mode normally uses stock ikernel.
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {staticOrigin} from './static-test.mjs';

if(!process.argv[2])throw Error('Supply the path to a fast lab site export');
const site=resolve(process.argv[2]);
const {server,url}=await staticOrigin(site);
const folder=mkdtempSync(resolve(tmpdir(),'dyld-test-'));
const probe=resolve(folder,'probe');
let browser;
try{
  execFileSync('xcrun',['-sdk','iphoneos','clang','-arch','arm64','-miphoneos-version-min=16.0',
    '-O1','-fobjc-arc','-framework','Foundation','-framework','IOKit','-lsqlite3',
    '-include','dyld-probe.h','../carryseed/tests/guest/foundation.m','-o',probe]);
  execFileSync('codesign',['-f','-s','-',probe]);
  browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
  const page=await browser.newPage();
  await page.route(url+'ikernel',r=>r.fulfill({path:resolve(site,'ikernel-system')}));
  await page.route(url+'foundation',r=>r.fulfill({path:probe}));
  await page.goto(url);
  await page.setInputFiles('#files',['Image','rootfs.img','data.img'].map(f=>resolve('../inputs',f)));
  const result=await page.evaluate(async()=>{
    const {runGuest}=await import('./client.js');
    const files=[...document.querySelector('#files').files];
    let tail='',error='';
    try{
      await runGuest(files,{backend:'unkernel',rounds:1,system:false,trace:true},d=>{
        if(d.type==='tty')tail=(tail+d.value).slice(-20000);
      },new AbortController().signal);
    }catch(e){error=e.message;}
    return {error,probe:tail.split(/[\r\n]+/).filter(l=>/dyld probe:|guest fault/.test(l)).join('\n')};
  });
  console.log(result.probe);
  assert.equal(result.error,'');
  assert.match(result.probe,/verified loader/);
}finally{
  await browser?.close();
  server.close();
  rmSync(folder,{recursive:true,force:true});
}
