import {chromium} from 'playwright-core';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const browser=await chromium.launch({headless:false,chromiumSandbox:true,ignoreDefaultArgs:['--enable-automation'],args:['--window-size=1280,860']});
try {
  const page=await browser.newPage({viewport:null});
  await page.goto(pathToFileURL(path.resolve('../outputs/Tabphone.html')).href);
  await page.setInputFiles('#picker',['Image','rootfs.img','data.img'].map(name=>path.resolve('inputs',name)));
  await page.click('#os');
  await page.click('#start');
  console.log(new Date(), await page.title(),await page.locator('#status').innerText());
  await page.waitForEvent('close',{timeout:0});
} finally { await browser.close(); }
