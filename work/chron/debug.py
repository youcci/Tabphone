from pathlib import Path
p=Path('chron/phase.mjs')
s=p.read_text().replace('  const requests=[];',"""  page.on('pageerror',e=>console.log('Error',String(e).slice(0,200)));
  page.on('console',m=>{if(['warning','error'].includes(m.type()))console.log(m.text().slice(0,200))});
  const requests=[];""").replace("  await page.waitForFunction(()=>window.framesSeen[0]?.home,undefined,{timeout:30000});","""  await page.waitForFunction(()=>window.framesSeen[0]?.home,undefined,{timeout:30000}).catch(async e=>{console.log(await page.evaluate(()=>[window.framesSeen?.length,document.body.innerText.slice(-480)]));throw e});""")
p.write_text(s)
