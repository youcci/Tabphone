from pathlib import Path
p=Path('app/quartz-library.mjs')
s=p.read_text()
s=s.replace("export const imageLibrary=", "export const siriLibrary=file=>library(file,['root','System','Library','PrivateFrameworks','SiriUICore.framework','default.metallib']);\nexport const imageLibrary=")
p.write_text(s)
p=Path('app/check-siri.mjs')
s=Path('app/check-mps.mjs').read_text()
s=s[:s.index('    const size=[64,32]')].replace('Compute,computePipeline','pipeline,Render').replace("pipeline,Render} from './metal-compute.mjs';","pipeline} from './metal-pipeline.mjs';export {Render} from './metal-render.mjs';").replace("imageLibrary","siriLibrary").replace('kernel coverage','SiriUICore draw')
p.write_text(s)
