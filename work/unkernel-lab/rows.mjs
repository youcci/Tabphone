// SPDX-License-Identifier: AGPL-3.0-only
// Only paired with the row-aware guest kit. Restrict the single request
// to an already granted, complete span. No extra bytes after the last row.
export async function collectPadding(client,record){
  const {buffer,offset,row,pitch,height}=record;
  const count=height-1,gap=pitch-row,total=count*gap,span=count*pitch+row;
  const start=buffer.at+offset;
  if(![offset,row,pitch,height,start,span,buffer.size].every(Number.isSafeInteger)||
     row<1||gap<1||count<1||count>4095||offset<0||start<0||start+span>256<<20||
     span+offset>buffer.size||total>4<<20)throw Error('Invalid Metal padding range');
  client.validate(start,span);
  const padding=typeof client.link.readRowGaps==='function'
    ?await client.link.readRowGaps(client.id,start+row,gap,pitch,count,total)
    :await client.link.post(10,new Uint8Array(new Uint32Array([start+row,gap,pitch,count]).buffer),client.id,total);
  if(padding.byteLength!==total)throw Error('Metal padding size');
  return data=>{
    if(data.length!==span)throw Error('Metal raster size');
    for(let i=0;i<count;i++)data.set(padding.subarray(i*gap,i*gap+gap),i*pitch+row);
  };
}
