// SPDX-License-Identifier: GPL-3.0-or-later
// Bridge three frequently executed PACGA encodings to Carryseed's exact
// per-process software operation. The build checks that the common function
// is an integer-only leaf. The caller has saved x16 and LR below the Darwin
// red zone. x8 is the sole architectural output.
.text
.macro SCALAR_GATE name, a, b
.balign 16
.globl \name
.hidden \name
.type \name, %function
\name:
    stp x0, x1, [sp, #-144]!
    stp x2, x3, [sp, #16]
    stp x4, x5, [sp, #32]
    stp x6, x7, [sp, #48]
    stp x9, x10, [sp, #64]
    stp x11, x12, [sp, #80]
    stp x13, x14, [sp, #96]
    stp x15, x17, [sp, #112]
    mrs x16, nzcv
    stp x16, x30, [sp, #128]
    mov x0, \a
    mov x1, \b
    bl lab_keyed_scalar
    mov x8, x0
    ldp x16, x30, [sp, #128]
    msr nzcv, x16
    ldp x15, x17, [sp, #112]
    ldp x13, x14, [sp, #96]
    ldp x11, x12, [sp, #80]
    ldp x9, x10, [sp, #64]
    ldp x6, x7, [sp, #48]
    ldp x4, x5, [sp, #32]
    ldp x2, x3, [sp, #16]
    ldp x0, x1, [sp], #144
    ret
.size \name, .-\name
.endm
SCALAR_GATE lab_x8_x10, x8, x10
SCALAR_GATE lab_x0_x8, x0, x8
SCALAR_GATE lab_x21_x8, x21, x8

// Fixed code to copy to each site-local trampoline. The loader supplies
// the branch back to the original PC + 4 and the literal gate address.
.balign 8
.globl lab_scalar_site
.hidden lab_scalar_site
lab_scalar_site:
    stp x16, x30, [sp, #-144]!
    ldr x16, 1f
    blr x16
    ldp x16, x30, [sp], #144
    brk #0
    nop
1:  .quad 0

// Probe through the same gates with the expected operand aliasing.
.globl lab_check_scalar
.hidden lab_check_scalar
.type lab_check_scalar, %function
lab_check_scalar:
    stp x21,x30,[sp,#-16]!
    mov x16,x0
    mov x8,x1
    mov x10,x2
    mov x0,x3
    mov x21,x4
    blr x16
    mov x0,x8
    ldp x21,x30,[sp],#16
    ret
.size lab_check_scalar, .-lab_check_scalar
.section .note.GNU-stack,"",%progbits
