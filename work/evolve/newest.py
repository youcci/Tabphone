from pathlib import Path
src=Path('app/check-guest-metal.mjs').read_text().replace("console.log(status,fresh", """console.log(i,status,fresh""").replace("if(process.env.CAPTURE)await page.screenshot({path:process.env.CAPTURE});", """if(process.env.CAPTURE)await page.screenshot({path:process.env.CAPTURE});
            if(i%10===0||i-wake===3)await page.screenshot({path:'evolve/final-'+i+'.png'});
            if(fs.existsSync('evolve/finish.done'))break;""")
src=src.replace("const fresh=pos<0?next:next.slice(pos+tail.length);","""const fresh=pos<0?next:next.slice(pos+tail.length);
          for(const row of fresh.split('\\n'))if(/guest breakpoint|abort_with|approximate time|guest fault/i.test(row))console.log(row.slice(0,170));""")
Path('evolve/newest.mjs').write_text(src)
Path('evolve/newest.sh').write_text(Path('evolve/full.sh').read_text().replace('app/check-guest-metal','evolve/newest').replace('full.png','newest.png').replace('OBSERVE=166','WAKE_DISPLAY=1 OBSERVE=155'))
