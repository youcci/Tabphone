from pathlib import Path
src=Path('accel/v.py').read_text()
a=src.index(" (folder/'worker.mjs')")
src=src[:a]+""" s=s.replace('active?80000:panelReady?300000','active?240000:panelReady?1400000')
"""+src[a:]
exec(src)
