import json,pathlib,subprocess,sys
D=pathlib.Path("tmp/rb")
p=pathlib.Path('tmp/next-'+sys.argv[1]+'.log').read_text(errors='ignore').splitlines()
q=[json.loads(line[8:]) for line in p if line.startswith("RBTRACE ")]
for e in q:
 for name,constant in zip(e['label'].split(' + '), [e['vertex'],e['fragment']]):
  tag=','.join(map(str,constant[0][2])) if constant else 'plain'
  f=D/(name+'-'+tag+'.log')
  if name=='vertex_only' or f.is_file():continue
  args=['tmp/air-lab/target/debug/examples/rb',name]
  if constant:args+=['0,36,'+tag]
  subprocess.run(args,stdin=(D/'default.metallib').open('rb'),stdout=f.open('wb'),check=True)
  subprocess.run(['python3',str(D/'slim.py'),str(f)],stdout=pathlib.Path(str(f)+'.ssa').open('wb'),check=True)
  txt=f.read_text().splitlines()
  print(f.stem,next((ln.split('inst=')[-1] for ln in txt if 'nargs=' in ln),'error'),len([l for l in txt if l.startswith('ARG ')]))
