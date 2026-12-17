from pathlib import Path
p=Path('app/virtual-metal.mjs')
s=p.read_text().replace('    this.next=4<<20;','    this.highWater=4<<20;').replace("""        const at=Math.ceil(this.next/align)*align;
        if(!size||!align||align>region||(align&(align-1))||at+size>region||nout!==1)return reply(invalid);
        this.blocks.set(at,size);this.next=at+size;""","""        if(!size||size>region||align>region||(align&(align-1))||nout!==1)return reply(invalid);
        // Keep the address of every live mapping stable. Reuse holes only
        // after the owner has returned them and scrub stale shared pages.
        const aligned=x=>Math.ceil(x/align)*align;
        let at=aligned(4<<20);
        for(const [base,len] of [...this.blocks].sort((a,b)=>a[0]-b[0])){
          if(at+size<=base)break;
          if(at<base+len)at=aligned(base+len);
        }
        if(at+size>region)return reply(invalid);
        if(at<this.highWater)await this.link.zero(this.id,at,Math.min(size,this.highWater-at));
        this.blocks.set(at,size);this.highWater=Math.max(this.highWater,at+size);""")
p.write_text(s)
p=Path('app/guest-metal.mjs')
s=p.read_text().replace('  wake(slot,bytes)', '''  async zero(id,at,size){
    // Use the ordinary bounded mailbox. The relay discards the pages
    // locally so no texture-sized region has to cross the bus.
    for(let i=0;i<size;i+=limit)await this.post(8,Math.min(size-i,limit),id,at+i);
  }
  wake(slot,bytes)''')
p.write_text(s)
p=Path('virtual-metal/link.c')
s=p.read_text().replace('    if((op!=2&&op!=3)||at>Region||n>Region-at)FAIL("invalid region span");','''    if(at>Region||n>Region-at)FAIL("invalid region span");
    if(op==8){
      if((at|n)&(Page-1))FAIL("unaligned clear");
      // fallocate(PUNCH_HOLE | KEEP_SIZE) on this client's memfd.
      if(call(47,regions[id],3,at,n,0,0)){
        for(u32 j=0;j<n;j++)bytes[j]=0;
        if(call(68,regions[id],(long)bytes,n,at,0,0)!=n)FAIL("region clear");
      }
      n=0;continue;
    }
    if(op!=2&&op!=3)FAIL("invalid region operation");''')
p.write_text(s)
