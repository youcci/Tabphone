// SPDX-License-Identifier: AGPL-3.0-only
// Identical calls and bodies for both layouts. The third and fourth
// methods are used once every 256 passes.
.text
.global _start
#ifdef ISOLATE
    // Keep all caller blocks out of the four routines' primary sets.
    // This padding precedes the entry point and is never executed.
    .space 512
#endif
_start:
    mov x0,#0
    adr x9,one
    adr x10,two
    adr x11,three
    adr x12,four
    movz x13,#8,lsl #16
1:
    blr x9
    blr x10
    tst x13,#255
    b.ne 2f
    blr x11
    blr x12
2:
    subs x13,x13,#1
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

.p2align 18
one:
    .rept 15
    add x0,x0,#1
    .endr
    ret
#ifdef COLLIDE
    .space (65540-64)
#else
    .space (65600-64)
#endif
two:
    .rept 15
    add x0,x0,#2
    .endr
    ret
#ifdef COLLIDE
    .space (65540-64)
#else
    .space (65600-64)
#endif
three:
    .rept 15
    add x0,x0,#3
    .endr
    ret
#ifdef COLLIDE
    .space (65540-64)
#else
    .space (65600-64)
#endif
four:
    .rept 15
    add x0,x0,#4
    .endr
    ret
