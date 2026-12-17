from pathlib import Path
src=Path('relay/qa.mjs').read_text()
src=src.replace('    window.delivery=[];','''    window.tickTimes=[];
    function track(t){
      window.tickTimes.push([t,performance.now()]);
      requestAnimationFrame(track);
    }
    requestAnimationFrame(track);
    window.delivery=[];''')
src=src.replace('const history=await page.evaluate(()=>window.historyFrames);', '''const history=await page.evaluate(()=>window.historyFrames);
        const ticks=await page.evaluate(()=>window.tickTimes);''')
src=src.replace('JSON.stringify({events,moments})','JSON.stringify({events,moments,ticks:ticks.filter(v=>v[0]>=start&&v[0]<=end).map(v=>v.map(t=>Math.round(t-start)))})')
src=src.replace("  console.log('Final corners',corners.at(-1));","""  console.log('Final corners',corners.at(-1));
  console.log('Final merge',(await page.locator('#log').textContent()).split('\\n').findLast(l=>l.startsWith('[merge] ')));""")
Path('smooth/diag.mjs').write_text(src)
