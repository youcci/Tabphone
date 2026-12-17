// Read only the framework library from the attached, immutable ext4 disk.
// Resolve the path from inode 2 without following symlinks, mounting the
// filesystem, reading the disk overlay or assuming a particular disk layout.
const root=['root','System','Library','Frameworks'];
export const quartzLibrary=file=>library(file,[...root,'QuartzCore.framework','default.metallib']);
const vector=['root','System','Library','PrivateFrameworks','VectorKit.framework'];
export const vectorLibrary=file=>library(file,[...vector,'default.metallib']);
export const alloyLibrary=file=>library(file,[...vector,'metal_libraries','AlloyCommonLibrary.metallib']);
export const siriLibrary=file=>library(file,['root','System','Library','PrivateFrameworks','SiriUICore.framework','default.metallib']);
export const imageLibrary=file=>library(file,[...root,'MetalPerformanceShaders.framework','Frameworks','MPSImage.framework','default.metallib']);
const limit=32*1024*1024;
const u16=(v,p)=>v.getUint16(p,true),u32=(v,p)=>v.getUint32(p,true);

async function library(file,path){
  const label=path.at(-2).split(".")[0];
  function requireValid(value){if(!value)throw Error("Unsupported "+label+" disk layout");}
  let reads=0,budget=2*limit;
  async function read(offset,length){
    requireValid(Number.isSafeInteger(offset)&&offset>=0&&length>0&&offset+length<=file.size&&
      ++reads<=2048&&(budget-=length)>=0);
    const buffer=await file.slice(offset,offset+length).arrayBuffer();
    requireValid(buffer.byteLength===length);
    return new DataView(buffer);
  }
  const sb=await read(1024,1024);
  const shift=u32(sb,24),flags=u32(sb,96),perGroup=u32(sb,40),inodeSize=u16(sb,88);
  requireValid(u16(sb,56)===0xef53&&shift<=6&&perGroup>0&&inodeSize>=128&&
    (flags&0x40)&&!(flags&0x10));
  const block=1024*(2**shift),stride=flags&128?u16(sb,254):32;
  requireValid(stride>=32&&stride<=block&&inodeSize<=block&&(!(flags&128)||stride>=64));
  async function contents(number,dir){
    requireValid(number>0&&number<=u32(sb,0));
    const group=Math.floor((number-1)/perGroup);
    const desc=await read((block===1024?2:1)*block+group*stride,stride);
    const table=u32(desc,8)+(flags&128?u32(desc,40)*2**32:0);
    const inode=await read(table*block+(number-1)%perGroup*inodeSize,inodeSize);
    const size=u32(inode,4);
    requireValid((u16(inode,0)&0xf000)===(dir?0x4000:0x8000)&&(u32(inode,32)&0x80000)&&
      !u32(inode,108)&&size>0&&size<=(dir?4*1024*1024:limit));
    const bytes=new Uint8Array(size);
    let at=0;
    async function extents(v,depth){
      const count=u16(v,2);
      requireValid(depth<=4&&depth===u16(v,6)&&u16(v,0)===0xf30a&&count>0&&12+count*12<=v.byteLength);
      for(let j=12;j<=12*count;j+=12){
        requireValid(at===u32(v,j)*block&&at<size);
        if(depth){
          const child=u32(v,j+4)+u16(v,j+8)*2**32;
          await extents(await read(child*block,block),depth-1);
        }else{
          const n=u16(v,j+4),start=u32(v,j+8)+u16(v,j+6)*2**32;
          requireValid(n&&n<=0x8000&&start);
          const length=Math.min(size-at,n*block);
          bytes.set(new Uint8Array((await read(start*block,length)).buffer),at);
          at+=length;
        }
      }
    }
    await extents(new DataView(inode.buffer,40,60),u16(inode,46));
    requireValid(at===size);
    return bytes;
  }
  let number=2;
  for(const name of path){
    const bytes=await contents(number,true),dir=new DataView(bytes.buffer);
    number=0;
    for(let i=0;i+8<=bytes.length;){
      const len=u16(dir,i+4),chars=bytes[i+6];
      requireValid(len>=8+chars&&!(len%4)&&i+len<=bytes.length&&i%block+len<=block);
      if(u32(dir,i)&&chars===name.length&&bytes.subarray(i+8,i+8+chars).every((v,k)=>v===name.charCodeAt(k))){
        number=u32(dir,i);break;
      }
      i+=len;
    }
    requireValid(number);
  }
  return contents(number,false);
}
