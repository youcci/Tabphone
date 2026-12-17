// SPDX-License-Identifier: AGPL-3.0-only
// An indirect call through an object, table probe and short method.
// The selector visits every method in a permuted order. Every method
// contributes a distinct value to the sum. No guest framework code.
.text
.global _start
_start:
    adrp x0, object
    add x0, x0, :lo12:object
    mov x1, #0
    mov x2, #0
    movz x12, #16, lsl #16
1:
    bl dispatch
    add x1, x1, #73
    subs x12, x12, #1
    b.ne 1b
    mov x0, x2
    sub sp, sp, #32
    add x1, sp, #31
    mov w2, #10
    strb w2, [x1]
2:
    udiv x3, x0, x2
    msub x4, x3, x2, x0
    add w4, w4, #48
    strb w4, [x1, #-1]!
    mov x0, x3
    cbnz x0, 2b
    mov x0, #1
    add x2, sp, #32
    sub x2, x2, x1
    mov x8, #64
    svc #0
    mov x0, #0
    mov x8, #93
    svc #0
.p2align 12
dispatch:
    cbz x0, fail
    ldr x8, [x0]
    and x9, x1, #(N-1)
    add x8, x8, x9, lsl #4
    ldp x10, x11, [x8]
    cmp x10, x9
    b.ne fail
    br x11
fail:
    mov x0, #1
    mov x8, #93
    svc #0
.p2align 12
methods:
.set i,0
.rept N
    ldr x3, [x0,#8]
    add x2, x2, x3
    add x2, x2, #i
    ret
    .set i,i+1
.endr
.section .rodata
.p2align 4
object:
    .quad table, 11
table:
.set i,0
.rept N
    .quad i, methods+i*16
    .set i,i+1
.endr
