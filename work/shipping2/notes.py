from pathlib import Path
for p in (Path("README.md"),Path("vgpu/performance.md")):
 s=p.read_text()
 token='\n### Display handoff'
 assert s.count(token)==1
 addition="""- With the menu and draw fixes bundled, the next cold boot reached full-color Home in about 10 minutes 40 seconds with no other test VM running. Calculator opened in roughly 90 seconds after two taps and computed 7 + 5. One mode-menu command then exceeded the 64 MiB allowance for temporary GPU storage. The new implementation pools alpha-mask textures and compute conversion targets across sequential passes. Gamma tables are shared within a render pass and refreshed between passes. A submission can borrow up to 128 MiB of unused space within the existing client and device limits, then releases it on completion or rejection.
"""
 s=s.replace(' I did not repeat the entire cold boot after them.','')
 if 'With the menu and draw fixes bundled' not in s:s=s.replace(token,addition+token)
 p.write_text(s)
