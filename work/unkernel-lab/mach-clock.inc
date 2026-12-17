// SPDX-License-Identifier: GPL-3.0-or-later
// Fast part of Carryseed's normal Mach time entry for kwemu. Its 1 GHz
// architectural counter is per-CPU, so use the same Linux CLOCK_MONOTONIC
// as commpage::absolute_time(). Never infer wall time from instructions.
// x17 is the thread host, x15/x16 are already saved by the trampoline.
// Use only the first 48 bytes of the idle fast-context scratch area.
#include <asm/unistd.h>
.macro LAB_CLOCK_NS fail
    add x16, x17, #TH_FAST_Q
    stp x0, x1, [x16]
    mrs x15, nzcv
    stp x8, x15, [x16, #16]
    mov x0, #1                       // CLOCK_MONOTONIC
    add x1, x16, #32                 // struct timespec
    mov x8, #__NR_clock_gettime
    svc #0
    add x16, x17, #TH_FAST_Q
    ldp x8, x15, [x16, #16]
    msr nzcv, x15
    ldr x1, [x16, #8]
    cbnz x0, 8f
    ldp x0, x15, [x16, #32]
    movz x16, #0xca00
    movk x16, #0x3b9a, lsl #16      // 1,000,000,000
    madd x0, x0, x16, x15
    adrp x16, g_fast_time_boot_cnt
    ldr x16, [x16, :lo12:g_fast_time_boot_cnt]
    sub x0, x0, x16
    // Restore the original input and use the general handler if the
    // subtraction underflowed or a 3x intermediate could overflow.
    lsr x15, x0, #62
    cbnz x15, 8f
    add x0, x0, x0, lsl #1
    mov x15, #125
    udiv x0, x0, x15
    b 9f
8:  ldr x0, [x17, #TH_FAST_Q]
    b \fail
9:
.endm

// Probe on temporary scratch before publishing the new mode. Also
// check that x1, x8 and flags survive an actual clock read in the guest.
.globl lab_clock_probe
.hidden lab_clock_probe
.type lab_clock_probe, %function
lab_clock_probe:
    mov x17, x0
    mov x1, #188
    mov x8, #904
    cmp x1, x8
    LAB_CLOCK_NS .Lclock_rejected
    b.hs .Lclock_rejected
    sub x1, x1, #188
    sub x8, x8, #904
    orr x1, x1, x8
    cbnz x1, .Lclock_rejected
    movz x15, #0x3600
    movk x15, #0x016e, lsl #16
    add x0, x0, x15
    ret
.Lclock_rejected:
    mov x0, #0
    ret
.size lab_clock_probe, .-lab_clock_probe
