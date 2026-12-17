// SPDX-License-Identifier: GPL-3.0-or-later
// Private relay message 11. The control page holds a 16-byte header,
// whole RGFX records, then optionally a 176-byte socket reply. All
// addresses below are relative to one client's shared memory grant.
enum { Wrapped=1, ShortPad=2, Full=4, RetryPlain=8, Invalid=16, WakeBytes=176 };
static u32 complete_ring(u8 *base,u32 at,const u32 *request,u32 n){
  if(n<16||n>Inline||(n&7))return Invalid;
  const u32 size=request[0],wake=request[1];
  const u64 seq=request[2]|((u64)request[3]<<32),max=(1ULL<<53)-1;
  if(size<256||size>(16<<20)||(size&(size-1))||at>Region-256-size||
     wake>=Fds||n<=16+(wake?WakeBytes:0)||(seq!=~(u64)0&&seq>max))return Invalid;
  if(!base||(at&7))return RetryPlain;
  u8 *ring=base+at;
  const u64 start=__atomic_load_n((u64 *)ring,__ATOMIC_ACQUIRE);
  const u64 consumed=__atomic_load_n((u64 *)(ring+64),__ATOMIC_ACQUIRE);
  if(start>max||consumed>start||((start|consumed)&7))return Invalid;
  if(start-consumed>size)return Full;
  const u32 end=n-(wake?WakeBytes:0);
  u32 status=0;
  u64 produced=start;
  // Validate ALL records and space (including any pad) before writing.
  // Only the relay owns the request. Never re-read mutable ring indices.
  for(u32 pass=0;pass<2;pass++){
    produced=start;
    for(u32 i=16;i<end;){
      const u32 type=request[i/4],len=request[i/4+1];
      if(!((type==1029&&len==24)||(type==1025&&len==32)||(type==1024&&len==48))||
         len>end-i)return Invalid;
      const u32 offset=produced&(size-1),tail=size-offset,pad=tail<len?tail:0;
      if(produced-consumed+pad+len>size)return Full;
      if(produced+pad+len>max)return Invalid;
      if(pad){
        status=Wrapped|(pad==8?ShortPad:0);
        if(pass){
          u32 *marker=(u32 *)(ring+256+offset);
          marker[0]=0;marker[1]=pad;
        }
        produced+=pad;
      }
      if(pass){
        u8 *dst=ring+256+(produced&(size-1));
        const u8 *src=(const u8 *)request+i;
        for(u32 j=0;j<len;j++)dst[j]=src[j];
      }
      produced+=len;
      i+=len;
    }
  }
  // A partial buffer releases events only. Keep the sequence for its suffix.
  if(seq!=~(u64)0)__atomic_store_n((u64 *)(ring+8),seq,__ATOMIC_RELEASE);
  __atomic_store_n((u64 *)ring,produced,__ATOMIC_RELEASE);
  return status;
}
