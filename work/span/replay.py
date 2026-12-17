from pathlib import Path
p=Path('app/measure.mjs')
s=p.read_text()
a="  await page.click('#start');"
assert s.count(a)==1
s=s.replace(a,"""  if(process.env.HINTS) {
    const fd=fs.openSync(saved,'r'),buf=Buffer.alloc(4096);
    assert.equal(fs.readSync(fd,buf,0,4096,0),4096);fs.closeSync(fd);
    const h=JSON.parse(buf.subarray(0,buf.indexOf(0)).toString());
    const previous=h.hints;
    const tail=fs.readFileSync('span/'+process.env.HINTS+'.private');
    assert.equal(tail.length%9,0);
    assert.ok(tail.length>0&&tail.length<=9*131072);
    h.hints=tail.length;
    buf.fill(0);buf.write(JSON.stringify(h));
    await page.evaluate(({head,tail,previous})=>{
      const first=Uint8Array.fromBase64(head),last=Uint8Array.fromBase64(tail);
      const post=Worker.prototype.postMessage;
      Worker.prototype.postMessage=function(data,...rest){
        if(data.type==='start' && data.resume){
          const a=data.resume;
          data.resume=new File([first,a.slice(4096,a.size-previous),last],a.name,{lastModified:a.lastModified,type:a.type});
          window.applied=last.length;
        }
        return post.call(this,data,...rest);
      };
    },{head:buf.toString('base64'),tail:tail.toString('base64'),previous});
  }
"""+a)
s=s.replace("  assert.deepEqual(requests,[url]);","  if(process.env.HINTS)assert.equal(await page.evaluate(()=>window.applied),fs.statSync('span/'+process.env.HINTS+'.private').size);\n  assert.deepEqual(requests,[url]);")
Path('span/replay.mjs').write_text(s)
Path('span/run.sh').write_text(Path('lookup/run.sh').read_text().replace('node app/measure.mjs','node span/replay.mjs'))
Path('span/match.sh').write_text("""set -eu
export LUMA=1 COMPOSITE=1
for d in mainone fullone fulltwo maintwo; do
  HINTS=${d[1,4]} zsh span/run.sh prism-$d
done
""")
