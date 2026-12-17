from pathlib import Path
exec(Path('relay/analysis.py').read_text().rsplit('for (kind,p),vs',1)[0])
for (kind,p),vs in sorted(d.items()):
 if p==1:continue
 print(kind,p,'thousands')
 print(' '.join(f'{name}='+','.join(str(round(x/1000))for x in values)for name,values in zip(names,zip(*vs)) if max(values)>850 and name not in 'wasm_bytes jit_steps bytes compileUs adoptedUs placeUs shareUs executed'.split()))
