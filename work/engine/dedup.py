from pathlib import Path
src=Path('engine/base/checkpoint.mjs').read_text()
i=src.index('export function saveVM')
src=src[:i]+'''// A sampled hash only finds a candidate. Compare every byte before
// referring to a page. A collision simply costs an extra stored page.
function pageKey(data){
  const words=new DataView(data.buffer,data.byteOffset,data.byteLength);
  let hash=0;
  for(let offset=0;offset<4096;offset+=68)
    hash=Math.imul(hash^words.getUint32(offset,true),0x9e3779b1);
  return hash;
}
function equalPage(a,b){
  if(a===b)return true;
  const left=new DataView(a.buffer,a.byteOffset,4096);
  const right=new DataView(b.buffer,b.byteOffset,4096);
  for(let i=0;i<4096;i+=4)
    if(left.getUint32(i,true)!==right.getUint32(i,true))return false;
  return true;
}
'''+src[i:]
i=src.index('  const counts=[];')
j=src.index('  // Only PC',i)
src=src[:i]+'''  const counts=[],copies=[];
  for(const id of [0,2]) {
    const layer=disks.layers[id],seen=new Map();
    const refs=new Uint8Array(layer.size*8),view=new DataView(refs.buffer);
    let at=0, buf=new Uint8Array(group*stride),used=0;
    for(const [index,value] of layer) {
      const key=pageKey(value),prior=seen.get(key);
      if(prior!==undefined&&equalPage(value,layer.get(prior))){
        view.setUint32(used,index,true);
        view.setUint32(used+4,prior,true);
        used+=8;
        continue;
      }
      seen.set(key,index);
      new DataView(buf.buffer).setUint32(at,index,true);
      buf.set(value,at+4);at+=stride;
      if(at===buf.length){parts.push(new Blob([buf]));at=0;}
    }
    if(at)parts.push(new Blob([buf.subarray(0,at)]));
    if(used)parts.push(new Blob([refs.subarray(0,used)]));
    counts.push(layer.size-used/8);
    copies.push(used/8);
  }
''' +src[j:]
src=src.replace("const header=new Uint8Array(headSize);","const header=new Uint8Array(headSize);\n  const version=copies.some(Boolean)?'TAB3':'TAB2';")
src=src.replace("{version:'TAB2',bytes,counts,hints", "{version,bytes,counts,copies,hints")
src=src.replace("version!=='TAB2'||![1,2,4]","!['TAB2','TAB3'].includes(version)||![1,2,4]")
i=src.index('  if(!Number.isSafeInteger(hints)')
j=src.index('  if(JSON.stringify(base)',i)
src=src[:i]+'''  // TAB2 stored every page. TAB3 stores unique pages followed by
  // (destination index, original index) pairs for each disk separately.
  const copies=version==='TAB2'?[0,0]:header.copies;
  const pair=a=>Array.isArray(a)&&a.length===2&&a.every(n=>Number.isSafeInteger(n)&&n>=0);
  if(!Number.isSafeInteger(hints)||hints<0||hints>hintLimit||hints%9||
    !['TAB2','TAB3'].includes(version)||!Number.isSafeInteger(bytes)||bytes<=0||
    !pair(counts)||!pair(copies)||counts[0]+copies[0]>3*2**18||
    counts[1]+copies[1]>Math.ceil(files[2].size/4096)||
    headSize+bytes+(counts[0]+counts[1])*stride+(copies[0]+copies[1])*8+hints!==file.size) invalid();
'''+src[j:]
src=src.replace('const buf=read(file.slice(at,at+n*stride)), view=new DataView(buf.buffer);', '''const buf=read(file.slice(at,at+n*stride));
      if(buf.byteLength!==n*stride)invalid();
      const view=new DataView(buf.buffer,buf.byteOffset,buf.byteLength);''').replace('if(index*4096>=size)', 'if(index*4096>=size||disks.layers[id].has(index))')
i=src.index('  }\n  let cache,baseOffset')
src=src[:i]+'''    for(let left=copies[id/2];left>0;left-=65536) {
      const n=Math.min(65536,left);
      const buf=read(file.slice(at,at+8*n));
      if(buf.byteLength!==8*n)invalid();
      const view=new DataView(buf.buffer,buf.byteOffset,buf.byteLength);
      for(let i=0;i<8*n;i+=8){
        const index=view.getUint32(i,true),prior=view.getUint32(i+4,true);
        if(index*4096>=size||disks.layers[id].has(index)||!disks.layers[id].has(prior))invalid();
        disks.sharePage(id,index,prior);
      }
      at+=buf.byteLength;
    }
'''+src[i:]
Path('app/checkpoint.mjs').write_text(src)
p=Path('Vetro/web/node/page-disk.mjs')
s=Path('engine/base/page-disk.mjs').read_text().replace('    this.cache=new Map();','    this.cache=new Map();\n    this.shared=new WeakSet();')
s=s.replace('  transfer(id,pos,bytes,write){','''  // Only checkpoint restore can share backing storage. Protect the
  // original page too. Any later write gets its own private array.
  sharePage(id,index,prior){
    const map=this.layers[id], value=map.get(prior);
    this.shared.add(value);
    map.set(index,value);
  }
  transfer(id,pos,bytes,write){''')
s=s.replace('          map.set(index,value);','''          map.set(index,value);
        }else if(this.shared.has(value)){
          value=n===page?new Uint8Array(page):value.slice();
          map.set(index,value);''')
p.write_text(s)
