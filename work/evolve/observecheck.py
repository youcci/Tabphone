from pathlib import Path
p=Path('app/check-guest-metal.mjs')
s=p.read_text()
s=s.replace('let size=log.length,connected=false;', 'let previous=log,connected=false,wake=-Infinity;')
s=s.replace("""          console.log((await page.innerText('#status')),(size>next.length?next.slice(-450):next.slice(size)).split('\\n').filter(l=>/GPU|Metal|backboardd|panel link/i.test(l)).slice(-12).join('\\n'));
          size=next.length;""","""          // The UI trims older console text as services start. Retain the
          // overlap so a single pipeline failure cannot scroll past the test.
          const tail=previous.slice(-512),pos=next.startsWith(previous)?previous.length-tail.length:next.indexOf(tail);
          const fresh=pos<0?next:next.slice(pos+tail.length);
          const status=await page.innerText('#status');
          console.log(status,fresh.split('\\n').filter(l=>l.includes('[GPU]')||l.includes('panel link')).join('\\n'));
          if(process.env.STRICT_METAL==='1')assert.doesNotMatch(fresh,/Rejected Metal buffer|Rejected GPU call|pipeline rejected/i);
          previous=next;
          if(process.env.WAKE_DISPLAY==='1'&&status==='Display asleep'&&i-wake>12){
            await page.click('[data-key="48"]');wake=i;
          }
          if(status==='Display connected'&&i-wake===5)await page.click('[data-key="swipe"]');""")
assert 'const fresh=' in s
p.write_text(s)
p=Path('README.md')
s=p.read_text().replace('Add `LONG_BOOT=1` to keep observing through the full interval even after the first frame.', '''Add `LONG_BOOT=1` to keep observing through the full interval even after the first frame. With `WAKE_DISPLAY=1` the test presses Wake when the display goes to sleep and tries a swipe 25 seconds later if the display is connected. Use `STRICT_METAL=1` to fail on a rejected command or pipeline during observation. A frame by itself does not establish that the system reached Home.''')
p.write_text(s)
