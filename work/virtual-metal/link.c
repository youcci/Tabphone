// SPDX-License-Identifier: GPL-3.0-or-later
// Runs inside the emulated Linux guest. Adapt Carryseed's SOCK_SEQPACKET
// GPU link and SCM_RIGHTS memory grants to a private virtio block mailbox.
// Only file descriptors created here can be passed or used for transfers.
typedef unsigned int u32;
typedef unsigned long u64;
typedef unsigned char u8;
static long call(long n,long a,long b,long c,long d,long e,long f) {
  register long x0 asm("x0")=a,x1 asm("x1")=b,x2 asm("x2")=c,x3 asm("x3")=d,
                x4 asm("x4")=e,x5 asm("x5")=f,x8 asm("x8")=n;
  asm volatile("svc 0":"+r"(x0):"r"(x1),"r"(x2),"r"(x3),"r"(x4),"r"(x5),"r"(x8):"memory","cc");
  return x0;
}
#define SYS(n,a,b,c) call(n,(long)(a),(long)(b),(long)(c),0,0,0)
#define LOG(msg) SYS(64,2,msg,sizeof(msg)-1)
#define FAIL(msg) do { LOG("Metal link: " msg "\n"); SYS(93,1,0,0); __builtin_unreachable(); } while(0)
enum { Page=4096, Limit=4*1024*1024, Port=8*1024*1024, Region=256*1024*1024, Clients=16, Fds=65 };
// Keep inline messages in the first disk sector even if a driver splits
// the rest of the page. A gather request carries (offset, length) pairs.
enum { Inline=512-16 };
#ifdef TABPHONE_COMPLETIONS
#include "completion.h"
#endif
static u32 header[1024] __attribute__((aligned(Page)));
static u8 bytes[Limit] __attribute__((aligned(Page)));
static int tick,disk,regions[Clients+1];
static u8 *mapped[Clients+1];
static struct { int fd; short events,revents; } sockets[Fds];

static void io(int write,void *buf,u32 length,long offset){
  if(length==0)return;
  long n=(length+Page-1)&-Page;
  long actual=call(write?68:67,disk,(long)buf,n,offset,0,0);
  if(actual!=n)FAIL("mailbox I/O");
}
static void transmit(int slot,u32 n,int region){
  if(slot<1||slot>=Fds||sockets[slot].fd<0||n>65536+176)FAIL("invalid reply");
  struct { void *base; u64 length; } vec={bytes,n};
  struct { u64 len; int level,type,fd,padding; } rights={20,1,1,region,0};
  struct { void *addr; u32 namelen,pad; void *iov; u64 count; void *control; u64 size; u32 flags,reserved; }
  message={0,0,0,&vec,1,region?&rights:0,region?sizeof(rights):0,0,0};
  SYS(211,sockets[slot].fd,&message,0x4000);
}
static void forward(int slot,long n){
  u32 op=n==-2?7:n>0?1:4;
  u8 *data=bytes, *small=(u8 *)(header+4);
  if(n<0)n=0;
  for(;;){
    if(n>Limit)FAIL("oversized request");
    if(n<=Inline){
      for(u32 j=0;j<n;j++)small[j]=data[j];
    }else io(1,data,n,Port+Page);
    data=bytes;
    header[0]=op;header[1]=n;header[2]=slot;header[3]=0;
    io(1,header,Page,Port);
    for(int polls=0;;polls++){
      io(0,header,Page,Port);
      if(header[0])break;
      if(polls>5000)FAIL("device timed out");
      // Most register replies arrive on the next browser task. Back
      // off for long shader builds without delaying short transfers.
      long wait[2]={0,polls<8?50000:1000000};
      SYS(101,wait,0,0);
    }
    op=header[0]; n=header[1];
    u32 id=header[2],at=header[3];
    if(n>Limit)FAIL("oversized response");
    if(n<=Inline&&(op==1||op==3||op==5)){
      for(u32 j=0;j<n;j++)bytes[j]=small[j];
    }
    if(op==1||op==4)tick=at;
    if(op==1){ // Reply to current packet. Pass a new region on kOpen.
      if(id>Clients)FAIL("client number");
      if(id){
        if(regions[id])FAIL("client already open");
        long fd=SYS(279,"rgfx",1,0);
        if(fd<0||SYS(46,fd,Region,0))FAIL("region creation");
        regions[id]=fd;
        // MAP_SHARED on this client's own memfd. For whole pages the
        // virtio driver can transfer them without a second guest copy.
        long base=call(222,0,Region,3,1,fd,0);
        mapped[id]=base>0?(u8 *)base:0;
      }
      if(n>Inline)io(0,bytes,n,Port+Page);
      if(n)transmit(slot,n,regions[id]);
      return;
    }
    if(op==4)return; // Wait for a later completion.
    if(op==5){
      if(n>Inline)io(0,bytes,n,Port+Page);
      transmit(id,n,0);
      n=0;continue;
    }
    if(id==0||id>Clients||!regions[id])FAIL("unknown region");
    if(op==6){
      if(mapped[id]){SYS(215,mapped[id],Region,0);mapped[id]=0;}
      SYS(57,regions[id],0,0);regions[id]=0;n=0;continue;
    }
#ifdef TABPHONE_COMPLETIONS
    if(op==11){
      const u32 wake=header[5];
      if(n<16||n>Inline||wake>=Fds||(wake&&sockets[wake].fd<0))FAIL("completion request");
      u32 status=complete_ring(mapped[id],at,header+4,n);
      if(status<Full&&wake){
        for(u32 j=0;j<WakeBytes;j++)bytes[j]=small[n-WakeBytes+j];
        transmit(wake,WakeBytes,0);
      }
      for(u32 j=0;j<4;j++)bytes[j]=(status>>(j*8))&255;
      n=4;continue;
    }
#endif
#ifdef TABPHONE_ROW_READS
    // Collect only the gaps between consecutive, fully overwritten rows.
    // The full region has already been checked by the browser client. Bound
    // every source and destination here as well, before touching the mapping.
    if(op==10){
      u32 pos=header[4],gap=header[5],pitch=header[6],rows=header[7];
      if(n!=16||!gap||gap>=pitch||!rows||rows>4095||
         (u64)gap*rows!=at||at>Limit||(u64)pos+(u64)pitch*(rows-1)+gap>Region)
        FAIL("invalid row gaps");
      for(u32 row=0;row<rows;row++){
        u8 *dst=bytes+row*gap;
        if(mapped[id]){
          const u8 *src=mapped[id]+pos+row*pitch;
          for(u32 j=0;j<gap;j++)dst[j]=src[j];
        }else if(call(67,regions[id],(long)dst,gap,pos+row*pitch,0,0)!=gap)
          FAIL("row gap read");
      }
      n=at;continue;
    }
#endif
    if(op==9){
      if(n==0||n>Inline||(n%8)||at>Limit)FAIL("invalid gather");
      u32 out=0;
      for(u32 i=4;i<4+n/4;i+=2){
        u32 pos=header[i],size=header[i+1];
        if(!size||pos>Region||size>Region-pos||size>at-out)FAIL("gather span");
        if(call(67,regions[id],(long)(bytes+out),size,pos,0,0)!=size)FAIL("gather read");
        out+=size;
      }
      if(out!=at)FAIL("gather length");
      n=out;continue;
    }
    if(at>Region||n>Region-at)FAIL("invalid region span");
    if(op==8){
      if((at|n)&(Page-1))FAIL("unaligned clear");
      // fallocate(PUNCH_HOLE | KEEP_SIZE) on this client's memfd.
      if(call(47,regions[id],3,at,n,0,0)){
        for(u32 j=0;j<n;j++)bytes[j]=0;
        if(call(68,regions[id],(long)bytes,n,at,0,0)!=n)FAIL("region clear");
      }
      n=0;continue;
    }
    if(op!=2&&op!=3)FAIL("invalid region operation");
    if(mapped[id]&&n>=Page&&!((at|n)&(Page-1))){
      if(op==2)data=mapped[id]+at;
      else {io(0,mapped[id]+at,n,Port+Page);n=0;}
      continue;
    }
    if(op==3&&n>Inline)io(0,bytes,n,Port+Page);
    if(call(op==2?67:68,regions[id],(long)bytes,n,at,0,0)!=n)FAIL("region I/O");
    if(op==3)n=0;
  }
}
void _start(void){
  disk=call(56,-100,(long)"/dev/vdc",2|0200000,0,0,0);
  if(disk<0)FAIL("no scratch disk");
  struct { unsigned short family; char path[10]; } name={1,"\0tab-metal"};
  int server=SYS(198,1,5,0);
  if(server<0||SYS(200,server,&name,sizeof(name))||SYS(201,server,32,0))FAIL("socket setup");
  for(int i=0;i<Fds;i++){sockets[i].fd=i?-1:server;sockets[i].events=1;}
  LOG("Metal link listening\n");
  for(;;){
    // A display wait can expire even if no more GPU requests arrive.
    long timeout[2]={0,10000000};
    long count=call(73,(long)sockets,Fds,tick?(long)timeout:0,0,0,0);
    if(count<0)FAIL("poll");
    if(!count){forward(1,-2);continue;}
    for(int i=1;i<Fds;i++)if(sockets[i].revents&&sockets[i].fd>=0){
      int fd=sockets[i].fd;
      long n=call(207,fd,(long)bytes,65536+176,0,0,0);
      forward(i,n);
      if(n<=0){SYS(57,fd,0,0);sockets[i].fd=-1;}
    }
    if(sockets[0].revents&1){
      int fd=SYS(202,server,0,0);
      int i=1;while(i<Fds&&sockets[i].fd>=0)i++;
      if(i<Fds)sockets[i].fd=fd;else SYS(57,fd,0,0);
    }
  }
}
