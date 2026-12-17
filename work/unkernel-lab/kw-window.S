// SPDX-License-Identifier: AGPL-3.0-only
// Call through a moving window in a 1 MiB code section. The overlapping,
// stationary and streaming variants each execute exactly 786432 calls.
// The 15 adds in each leaf depend on the block number, so dispatching
// a stale block changes the sum even if the instruction count matches.
.text
.globl _start
_start:
    mov x0,#0
    mov x9,#0
    adrp x10, blocks
    add x10,x10,:lo12:blocks
#ifdef STREAM
    mov x11,#48
#else
    mov x11,#96
#endif
1:
    mov x12,x9
#ifdef STREAM
    mov x13,#16384
#else
    mov x13,#8192
#endif
2:
    add x14,x10,x12,lsl #6
    blr x14
    add x12,x12,#1
    and x12,x12,#16383
    subs x13,x13,#1
    b.ne 2b
#if !defined(STREAM) && !defined(STILL)
    add x9,x9,#1024
    and x9,x9,#16383
#endif
    subs x11,x11,#1
    b.ne 1b
    sub sp,sp,#32
    add x1,sp,#31
    mov w2,#10
    strb w2,[x1]
3:
    udiv x3,x0,x2
    msub x4,x3,x2,x0
    add w4,w4,#48
    strb w4,[x1,#-1]!
    mov x0,x3
    cbnz x0,3b
    mov x0,#1
    add x2,sp,#32
    sub x2,x2,x1
    mov x8,#64
    svc #0
    mov x0,#0
    mov x8,#93
    svc #0
.p2align 12
blocks:
.set current,0
.rept 16384
    add x0,x0,#(current & 4095)
    add x0,x0,#(current >> 12)
    .rept 13
      add x0,x0,#1
    .endr
    ret
    .set current,current+1
.endr
