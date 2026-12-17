// SPDX-License-Identifier: AGPL-3.0-only
// One popular routine and four less frequent indirect callees per page.
// EARLY stops using the neighbors while the common routine keeps running.
.text
.globl _start
_start:
    mov x0, #0
    adr x10, functions
    mov x11, #24
page:
    mov x12, #49152
visit:
    blr x10
#ifdef EARLY
    cmp x12, #10, lsl #12
    b.ls again
#endif
    tbnz x12, #0, again
    ubfx x13, x12, #1, #2
    add x13, x13, #1
    add x13, x10, x13, lsl #6
    blr x13
again:
    subs x12, x12, #1
    b.ne visit
    add x10, x10, #1, lsl #12
    subs x11, x11, #1
    b.ne page
    sub sp, sp, #32
    add x1, sp, #31
    mov w2, #10
    strb w2, [x1]
decimal:
    udiv x3, x0, x2
    msub x4, x3, x2, x0
    add w4, w4, #48
    strb w4, [x1, #-1]!
    mov x0, x3
    cbnz x0, decimal
    mov x0, #1
    add x2, sp, #32
    sub x2, x2, x1
    mov x8, #64
    svc #0
    mov x0, #0
    mov x8, #93
    svc #0

.p2align 12
functions:
.rept 24
    .p2align 12
    .rept 5
        .rept 15
            add x0, x0, #1
        .endr
        ret
    .endr
.endr
