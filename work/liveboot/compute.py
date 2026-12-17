from pathlib import Path
p=Path("app/metal-compute.mjs")
s="import {tileKernels,dispatchTile} from './metal-tile.mjs';\n"+p.read_text()
i=s.index('    const entry=new TextEncoder()')
j=s.index('    check(profile,',i)
s=s[:i]+'''    const tile=tileKernels.indexOf(name);
    let profile;
    if(tile>=0)profile=138+tile;
    else{
      const entry=new TextEncoder().encode(name);
      check(entry.length>0&&entry.length<=16,'unsupported kernel');
      const ptr=api.reserve(entry.length);
      check(ptr,'kernel memory');
      new Uint8Array(api.memory.buffer,ptr,entry.length).set(entry);
      profile=api.image_profile();
    }
'''+s[j:]
s=s.replace("size:0,code,limit,formats", "size:0,code,limit,tile:tile>=0?profile:0,formats")
s=s.replace("  op(op,v){","  op(op,v,dirty){")
s=s.replace("      case 8205:case 8207:{","""      case 8204:
        check(v.byteLength===16&&q(0)>0&&q(1)>0&&q(0)*q(1)<=4096,'imageblock dimensions');
        this.block=[q(0),q(1)];break;
      case 8205:case 8207:{""")
s=s.replace("        this.dispatch(w,h);break;", """        if(this.kernel.tile)return dispatchTile(this,[Math.ceil(w/q(3)),Math.ceil(h/q(4)),q(3),q(4)],dirty);
        this.dispatch(w,h);break;""")
p.write_text(s)
p=Path("app/metal-commands.mjs")
s=p.read_text().replace("if(active===2){compute.op(op,v);continue;}","if(active===2){const pending=compute.op(op,v,dirty);if(pending)await pending;continue;}")
p.write_text(s)
