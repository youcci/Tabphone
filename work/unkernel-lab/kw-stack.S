// SPDX-License-Identifier: AGPL-3.0-only
// Standalone AArch64 Linux microbenchmark for register saves and restores.
// Each loop calls a leaf that preserves the callee-saved integer registers.
// Recheck the return value and the restored register sum on every iteration.
.text
.globl _start
_start:
    mov x0, #0
    mov x19, #1
    mov x20, #2
    mov x21, #3
    mov x22, #4
    mov x23, #5
    mov x24, #6
    mov x25, #7
    mov x26, #8
    mov x27, #9
    mov x28, #10
    mov x15, #16
    lsl x15, x15, #16
    mov x16, #0
1:
    bl rotate
    add x16, x16, #55
    cmp x0, x16
    b.ne fail
    add x1, x19, x20
    add x2, x21, x22
    add x3, x23, x24
    add x4, x25, x26
    add x5, x27, x28
    add x1, x1, x2
    add x3, x3, x4
    add x1, x1, x3
    add x1, x1, x5
    cmp x1, #55
    b.ne fail
    subs x15, x15, #1
    b.ne 1b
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
    b done
fail:
    mov x0, #1
done:
    mov x8, #93
    svc #0
.p2align 5
rotate:
    sub sp, sp, #96
    stp x29, x30, [sp, #80]
    stp x27, x28, [sp, #64]
    stp x25, x26, [sp, #48]
    stp x23, x24, [sp, #32]
    stp x21, x22, [sp, #16]
    stp x19, x20, [sp]
    mov x29, sp
    add x19, x19, x20
    add x21, x21, x22
    add x23, x23, x24
    add x25, x25, x26
    add x27, x27, x28
    add x19, x19, x21
    add x23, x23, x25
    add x19, x19, x23
    add x19, x19, x27
    add x0, x0, x19
    ldp x19, x20, [sp]
    ldp x21, x22, [sp, #16]
    ldp x23, x24, [sp, #32]
    ldp x25, x26, [sp, #48]
    ldp x27, x28, [sp, #64]
    ldp x29, x30, [sp, #80]
    add sp, sp, #96
    ret
