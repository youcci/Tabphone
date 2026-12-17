from pathlib import Path
for p in (Path("README.md"),Path("vgpu/performance.md")):
 s=p.read_text()
 token='\n### Display handoff'
 assert s.count(token)==1
 addition="""- An uninterrupted four-core run on the unmodified standalone page passed the full Home → Settings → scroll → Control Center check. This was the version just before the new display handoff. I saw the icons over black first. The wallpaper arrived later, roughly 21 minutes after launch, with other test VMs running. Settings completed a 542-operation submission with `glass_background_sdf_cr_lph`. Control Center over the scrolled Settings page completed 1,735 operations with both background families. The test matched the Home icons, dock and wallpaper, the Settings header and rows and the Control Center sliders. It exited after roughly 24 minutes with zero reported Metal rejections, no page errors, no further HTTP requests and unchanged input modification times. The Home, Settings and Control Center over Settings screenshots are from that run.
"""
 if 'An uninterrupted four-core run' not in s:s=s.replace(token,addition+token)
 if p.name=='README.md':
  token='For the stock 24B156 layout, run'
  start=s.index(token)
  end=s.index('\n',start)
  if 'CHECK_CLOCK=1' not in s:s=s[:end]+"""

Set `CHECK_CLOCK=1` for a separate fresh boot. The test opens Clock, checks the World Clock tab and first time, switches to Stopwatch and requires a subsequent QuartzCore foreground draw plus the stopped digits and Start button. Use a new launcher URL per test. Both app tests assume the default Home icon positions. `CAPTURE=/path/to/screen.png` saves the latest view and a separate screenshot at each verified stage."""+s[end:]
 p.write_text(s)
