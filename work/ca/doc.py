from pathlib import Path
src=Path('ca/prev/README.md').read_text()
perf=Path('ca/prev/Tabphone-performance.md').read_text()
perf=perf.replace('[Control Center over Clock](Tabphone-ControlCenter-Clock.png)','[Control Center over Clock](Tabphone-ControlCenter-Clock.png) · [Control Center over Settings](Tabphone-ControlCenter-Settings.png)')
overview=Path('ca/overview.md').read_text().strip()+'\n\n'
tech=Path('ca/technical.md').read_text().strip()+'\n\n'
Path('ca/performance.md').write_text(perf[:perf.index('**Liquid Glass**')]+overview+perf[perf.index('## Display sizing'):])
src=src[:src.index('**Liquid Glass**')]+overview+tech+src[src.index('### Display tests'):]
src=src.replace('The backdrop build passed 432 Rust library tests and 45 JavaScript tests','The material build passed 435 Rust library tests and 49 JavaScript tests')
src=src.replace('This test assumes an unlocked iPhone Home Screen','Add MATERIALS=1 to require the early WebGPU backdrop and module profiles from a 24B156 session. This test assumes an unlocked iPhone Home Screen')
src=src.replace('uses WebGPU to simulate translucent system controls during a session.', 'uses selected iOS material requests to prepare WebGPU effects before software compositing.')
Path('README.md').write_text(src)
