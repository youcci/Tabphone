from pathlib import Path
src=Path('milestone/values.py').read_text()
a=src.index("entries={");b=src.index("\n",a)
src=src[:a]+"""entries={'0x1843af92c':'0xf73954f034389213','0x1843c3c04':'0xa3edbf74af137e81','0x1843fad78':'0x4f844ac53eb06652','0x1843b467c':'0x4b0e00abf884ef7a'}"""+src[b:]
src=src.replace("Path('milestone/render-values.rs').read_text()","Path('milestone/render-values.rs').read_text().split('fn render_values(')[0]+Path('milestone/modifiers.rs').read_text()").replace('i+=93','i+=48').replace('i+93','i+48')
exec(src)
