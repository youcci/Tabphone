from pathlib import Path
p=Path('app/metal-home-check.mjs')
s=p.read_text()
s=s.replace("    if(screen==='clock'){","""    if(screen==='lock'){
      // Wallpaper above the clock and behind the flashlight. The dock
      // replaces the blue patch with a green icon after unlocking.
      return patch(170,32,red)&&patch(44,562,blue)&&!patch(44,562,green);
    }
    if(screen==='clock'){""")
p.write_text(s)
p=Path('app/benchmark-metal.mjs')
s=p.read_text().replace('guest fault|abort_with|panel link','guest fault|abort_with|ended without notice|panel link')
i=s.index('    // A faster startup')
j=s.index('    if(i%3===0)',i)
s=s[:i]+'''    // Display connection alone can still show the boot logo. Wait for
    // both the glass submission and the wallpaper before swiping.
    if(!k&&state==='Display connected'&&i-swipe>=20&&glass.includes('glass_background_')
        &&await stockScreen(page,'lock')){
      await capture('lock');
      await page.click('[data-key="swipe"]');swipe=i;console.log('SWIPE');
    }
'''+s[j:]
p.write_text(s)
