from pathlib import Path
src=Path('app/blend.mjs')
s=src.read_text().replace('''      if(op===MATRIX&&!this.pipelines[MATRIX]){
        if(Atomics.compareExchange(control,0,REQUEST,0)===REQUEST)Atomics.notify(control,0);
        continue;
      }''','''      if(op===MATRIX&&!this.pipelines[MATRIX]){
        Atomics.store(control,3,1);
        if(Atomics.compareExchange(control,0,REQUEST,DONE)===REQUEST)Atomics.notify(control,0);
        continue;
      }''')
src.write_text(s)
src=Path('Vetro/web/node/blend.mjs')
s=src.read_text().replace('if(!dims||Atomics.load(control,0)===OFF)return 0;', 'if(!dims||Atomics.load(control,0)===OFF||(op===MATRIX&&Atomics.load(control,3)))return 0;').replace('    input.set(pair.subarray(0,bytes));','    if(op===MATRIX&&Atomics.load(control,3))return 0;\n    input.set(pair.subarray(0,bytes));')
src.write_text(s)
