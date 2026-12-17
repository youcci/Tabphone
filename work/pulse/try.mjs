import {chromium} from 'playwright-core';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const launcher=spawn('../outputs/Open Tabphone.command',['--serve-test'],{stdio:['ignore','pipe','inherit']});
const lines=createInterface({input:launcher.stdout});
const {value:url}=await lines[Symbol.asyncIterator]().next();
assert.match(url,/^http:\/\/127\.0\.0\.1:[0-9]+\/[\w-]+\/Tabphone\.html$/);
const browser=await chromium.launch({channel:'chrome',headless:false,chromiumSandbox:true,ignoreDefaultArgs:['--enable-automation'],args:['--window-size=1280,920']});
try {
 const page=await browser.newPage({viewport:null});
 await page.goto(url);
 assert.ok(await page.evaluate(()=>crossOriginIsolated));
 const files=['inputs/Image','inputs/rootfs.img','inputs/data.img'];
 await page.setInputFiles('#picker',files.map(f=>path.resolve(f)));
 assert.equal(await page.inputValue('#cores'),'4');
 await page.check('#virtual');
 assert.ok(!(await page.isChecked('#compact')));
 await page.bringToFront();
 assert.ok(await page.isChecked('#virtual'));
 assert.ok(await page.isEnabled('#start'));
 console.log('Ready',await page.title(),await page.innerText('#status'), 'four cores, Experimental Metal');
 if(!page.isClosed())await page.waitForEvent('close',{timeout:0});
}finally{await browser.close();}
