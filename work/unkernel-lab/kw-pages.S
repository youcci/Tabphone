// SPDX-License-Identifier: AGPL-3.0-only
// Run the same 786432 indirect calls against one eight-instruction leaf
// per 4 KiB page. A different offset and addend distinguish every page.
.text
.globl _start
_start:
    mov x0,#0
    adrp x10, blocks
    add x10,x10,:lo12:blocks
    mov x11,#(786432/PAGES)
1:
    mov x12,#0
    mov x13,#PAGES
2:
    add x14,x10,x12,lsl #12
    and x15,x12,#127
    add x14,x14,x15,lsl #5
    blr x14
    add x12,x12,#1
    subs x13,x13,#1
    b.ne 2b
    subs x11,x11,#1
    b.ne 1b
    sub sp,sp,#32
    add x1,sp,#31
    mov w2,#10
    strb w2,[x1]
    mov x2,#10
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
.rept PAGES
    .space (current & 127)*32
    add x0,x0,#current
    .rept 6
      add x0,x0,#1
    .endr
    ret
    .space 4096-32-((current & 127)*32)
    .set current,current+1
.endr
