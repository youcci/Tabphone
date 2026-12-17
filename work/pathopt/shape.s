0x184598d20 fcvtn	v27.4h, v28.4s
0x184598d24 fcsel	h25, h26, h25, mi
0x184598d28 fmul	h25, h25, h20
0x184598d2c fcvtzs	w10, h25
0x184598d30 fmul	v25.4h, v27.4h, v21.4h
0x184598d34 mov	v25.s[1], v22.s[0]
0x184598d38 cmn	w10, #8, lsl #12                // =32768
0x184598d3c fmaxnm	v25.4h, v25.4h, v23.4h
0x184598d40 mov	v25.s[1], v22.s[0]
0x184598d44 fminnm	v25.4h, v25.4h, v24.4h
0x184598d48 fcvtl	v25.4s, v25.4h
0x184598d4c csel	w10, w10, w8, gt
0x184598d50 fcvtzs	v25.4s, v25.4s
0x184598d54 str	b25, [sp, #14]
0x184598d58 mov	s25, v25.s[1]
0x184598d5c stur	b25, [sp, #15]
0x184598d60 ldrh	w11, [sp, #14]
0x184598d64 cmp	w10, w9
0x184598d68 csel	w10, w10, w9, lt
0x184598d6c fadd	v2.2s, v2.2s, v0.2s
0x184598d70 strh	w10, [x2]
0x184598d74 strh	w11, [x2, #2]
0x184598d78 add	x2, x2, #4
0x184598d7c sub	w1, w1, #1
0x184598d80 cbnz	w1, #-308
0x184598d84 ldp	d9, d8, [sp, #16]
0x184598d88 add	sp, sp, #32
0x184598d8c ret
0x184598d90 cbz	w1, #1064
0x184598d94 sub	sp, sp, #176
0x184598d98 stp	d15, d14, [sp, #112]
0x184598d9c stp	d13, d12, [sp, #128]
0x184598da0 stp	d11, d10, [sp, #144]
0x184598da4 stp	d9, d8, [sp, #160]
0x184598da8 ldr	w8, [x0, #8]
0x184598dac lsl	w9, w8, #1
0x184598db0 ldp	x11, x10, [x0, #16]
0x184598db4 add	x10, x10, #32
0x184598db8 ubfiz	x12, x9, #2, #32
0x184598dbc ldr	d6, [x10, x12]
0x184598dc0 ldur	d1, [x0, #84]
0x184598dc4 ldur	d2, [x0, #92]
0x184598dc8 add	x10, x11, #32
0x184598dcc lsl	x9, x9, #2
0x184598dd0 ldr	d3, [x10, x9]
0x184598dd4 ldrb	w9, [x0, #48]
0x184598dd8 ldr	x10, [x0, #104]
0x184598ddc add	x8, x8, x8, lsl #1
0x184598de0 add	x11, x10, x8, lsl #4
0x184598de4 ldr	d4, [x11]
0x184598de8 ldr	s0, [x11, #12]
0x184598dec add	x8, x11, #16
0x184598df0 ldur	d5, [x11, #20]
0x184598df4 stp	d5, d6, [sp, #88]
0x184598df8 ldp	s7, s5, [x11, #36]
0x184598dfc fabs	s5, s5
0x184598e00 adrp	x10, #1466368
0x184598e04 ldr	s6, [x10, #2548]
0x184598e08 fmul	s16, s5, s6
0x184598e0c ldp	s17, s6, [x11, #28]
0x184598e10 fcmp	s6, s7
0x184598e14 str	s7, [sp, #84]
0x184598e18 str	s6, [sp, #60]
0x184598e1c fcsel	s6, s7, s6, mi
0x184598e20 adrp	x10, #1466368
0x184598e24 ldr	s7, [x10, #2552]
0x184598e28 fmul	s5, s5, s7
0x184598e2c fmadd	s5, s5, s6, s16
0x184598e30 dup	v5.2s, v5.s[0]
0x184598e34 str	d5, [sp, #48]
0x184598e38 str	q16, [sp, #64]
0x184598e3c dup	v6.2s, v16.s[0]
0x184598e40 fcvt	h0, s0
0x184598e44 ld1	{ v17.s }[1], [x8]
0x184598e48 stp	q0, q17, [sp, #16]
0x184598e4c mov	s0, v4.s[1]
0x184598e50 fmov	v5.2s, #1.00000000
0x184598e54 mov	v17.16b, v6.16b
0x184598e58 fdiv	v5.2s, v5.2s, v6.2s
0x184598e5c str	d5, [sp, #8]
0x184598e60 fmov	s21, #1.00000000
0x184598e64 fdiv	s0, s21, s0
0x184598e68 str	s0, [sp, #4]
0x184598e6c mov	w8, #5                          // =0x5
0x184598e70 fmov	s0, w8
0x184598e74 fmov	s5, w9
0x184598e78 cmeq	v0.8b, v5.8b, v0.8b
0x184598e7c dup	v23.8b, v0.b[0]
0x184598e80 movi	d25, #0000000000000000
0x184598e84 fmov	s26, #-1.00000000
0x184598e88 adrp	x8, #1466368
0x184598e8c ldr	s27, [x8, #2556]
0x184598e90 adrp	x8, #1466368
0x184598e94 ldr	s28, [x8, #2560]
0x184598e98 adrp	x8, #1466368
0x184598e9c ldr	s29, [x8, #2564]
0x184598ea0 adrp	x8, #1466368
0x184598ea4 ldr	s30, [x8, #2568]
0x184598ea8 adrp	x8, #1466368
0x184598eac ldr	s31, [x8, #2572]
0x184598eb0 mov	w8, #43851                      // =0xab4b
0x184598eb4 movk	w8, #16323, lsl #16
0x184598eb8 dup	v9.2s, w8
0x184598ebc mov	w8, #22167                      // =0x5697
0x184598ec0 movk	w8, #48903, lsl #16
0x184598ec4 dup	v10.2s, w8
0x184598ec8 adrp	x8, #1466368
0x184598ecc ldr	s11, [x8, #2576]
0x184598ed0 adrp	x8, #1466368
0x184598ed4 ldr	s12, [x8, #2580]
0x184598ed8 movi	v14.2d, #0000000000000000
0x184598edc mov	w8, #22512                      // =0x57f0
0x184598ee0 mov	w9, #-32768                     // =0xffff8000
0x184598ee4 mov	w10, #32767                     // =0x7fff
0x184598ee8 adrp	x11, #1462272
0x184598eec adrp	x12, #1462272
0x184598ef0 ldr	d13, [x11]
0x184598ef4 ldr	d15, [x12, #8]
0x184598ef8 fcmgt	v0.2s, v3.2s, v2.2s
0x184598efc bsl	v0.8b, v2.8b, v3.8b
0x184598f00 fcmgt	v5.2s, v1.2s, v0.2s
0x184598f04 bit	v0.8b, v1.8b, v5.8b
0x184598f08 mov	v24.8b, v23.8b
0x184598f0c bsl	v24.8b, v0.8b, v3.8b
0x184598f10 fabs	v0.2s, v24.2s
0x184598f14 fsub	v0.2s, v0.2s, v4.2s
0x184598f18 ldr	d5, [sp, #48]
0x184598f1c fadd	v6.2s, v5.2s, v0.2s
0x184598f20 fcvt	h5, s6
0x184598f24 mov	s7, v6.s[1]
0x184598f28 fcvt	h7, s7
0x184598f2c fcmp	h5, h7
0x184598f30 fadd	v18.2s, v17.2s, v0.2s
0x184598f34 fcsel	h0, h7, h5, mi
0x184598f38 ldr	d5, [sp, #8]
0x184598f3c fmul	v5.2s, v18.2s, v5.2s
0x184598f40 fmaxnm	v7.2s, v5.2s, v25.2s
0x184598f44 fabs	v5.2s, v7.2s
0x184598f48 mov	s18, v5.s[1]
0x184598f4c fcmp	s5, s18
0x184598f50 fcsel	s16, s18, s5, mi
0x184598f54 fcsel	s18, s5, s18, mi
0x184598f58 fdiv	s18, s18, s16
0x184598f5c fcsel	s8, s21, s26, mi
0x184598f60 fcmp	s18, s21
0x184598f64 fmaxnm	v20.2s, v6.2s, v25.2s
0x184598f68 fcsel	s18, s21, s18, gt
0x184598f6c fmul	v19.2s, v20.2s, v20.2s
0x184598f70 faddp	s19, v19.2s
0x184598f74 movi	d22, #0000000000000000
0x184598f78 mov	v22.s[0], v19.s[0]
0x184598f7c fcmp	s16, #0.0
0x184598f80 fcsel	s16, s16, s18, eq
0x184598f84 frsqrte	v18.2s, v22.2s
0x184598f88 fmul	v19.2s, v18.2s, v18.2s
0x184598f8c frsqrts	v19.2s, v22.2s, v19.2s
0x184598f90 fmul	v18.2s, v19.2s, v18.2s
0x184598f94 fmul	v19.2s, v18.2s, v18.2s
0x184598f98 frsqrts	v19.2s, v22.2s, v19.2s
0x184598f9c fmul	v7.2s, v7.2s, v7.2s
0x184598fa0 faddp	s7, v7.2s
0x184598fa4 fsqrt	s7, s7
0x184598fa8 fcmp	s7, s21
0x184598fac fmul	v18.2s, v18.2s, v19.2s
0x184598fb0 fcsel	s19, s21, s7, gt
0x184598fb4 fnmsub	s22, s16, s8, s8
0x184598fb8 fmov	s8, #0.50000000
0x184598fbc fadd	s22, s22, s8
0x184598fc0 fcmp	s22, s21
0x184598fc4 fcsel	s22, s21, s22, gt
0x184598fc8 fcmp	s22, #0.0
0x184598fcc fmul	v18.2s, v20.2s, v18.s[0]
0x184598fd0 fcvtn	v18.4h, v18.4s
0x184598fd4 dup	v20.2s, v6.s[1]
0x184598fd8 fcmgt	v6.2s, v6.2s, v20.2s
0x184598fdc fcsel	s20, s14, s22, mi
0x184598fe0 zip1	v6.4h, v6.4h, v6.4h
0x184598fe4 uzp1	v6.4h, v6.4h, v0.4h
0x184598fe8 movi	v22.2s, #60, lsl #24
0x184598fec movi	v8.2s, #60, lsl #8
0x184598ff0 bsl	v6.8b, v8.8b, v22.8b
0x184598ff4 faddp	h22, v18.2h
0x184598ff8 fcmp	h22, #0.0
0x184598ffc csetm	w11, gt
0x184599000 dup	v22.4h, w11
0x184599004 bit	v6.8b, v18.8b, v22.8b
0x184599008 fcmge	v18.2s, v24.2s, #0.0
0x18459900c uzp1	v18.4h, v18.4h, v0.4h
0x184599010 fneg	v22.4h, v6.4h
0x184599014 bif	v6.8b, v22.8b, v18.8b
0x184599018 fmadd	s18, s16, s28, s27
0x18459901c fmadd	s18, s18, s16, s29
0x184599020 fmadd	s18, s18, s16, s30
0x184599024 fmadd	s18, s18, s16, s31
0x184599028 fmul	s16, s16, s16
0x18459902c fmul	s16, s16, s19
0x184599030 fmadd	s16, s16, s18, s21
0x184599034 fadd	s7, s7, s21
0x184599038 fdiv	s16, s26, s16
0x18459903c fadd	s7, s7, s16
0x184599040 mov	v16.16b, v10.16b
0x184599044 fmla	v16.2s, v9.2s, v5.2s
0x184599048 fmaxnm	v5.2s, v16.2s, v25.2s
0x18459904c fmul	v5.2s, v5.2s, v5.2s
0x184599050 faddp	s5, v5.2s
0x184599054 fsqrt	s5, s5
0x184599058 fsub	s16, s11, s7
0x18459905c fmadd	s5, s5, s12, s16
0x184599060 ldr	s16, [sp, #60]
0x184599064 fmul	s16, s5, s16
0x184599068 ldr	s18, [sp, #84]
0x18459906c fnmsub	s5, s5, s18, s16
0x184599070 fadd	s7, s7, s26
0x184599074 fadd	s7, s7, s16
0x184599078 fmul	s16, s4, v24.s[1]
0x18459907c ldr	s18, [sp, #4]
0x184599080 fmul	s16, s16, s18
0x184599084 mov	v24.s[1], v16.s[0]
0x184599088 fmul	v16.2s, v24.2s, v24.2s
0x18459908c faddp	s16, v16.2s
0x184599090 fmadd	s5, s5, s20, s7
0x184599094 movi	d7, #0000000000000000
0x184599098 mov	v7.s[0], v16.s[0]
0x18459909c frsqrte	v16.2s, v7.2s
0x1845990a0 fmul	v18.2s, v16.2s, v16.2s
0x1845990a4 frsqrts	v18.2s, v7.2s, v18.2s
0x1845990a8 fmul	v16.2s, v18.2s, v16.2s
0x1845990ac fmul	v18.2s, v16.2s, v16.2s
0x1845990b0 frsqrts	v7.2s, v7.2s, v18.2s
0x1845990b4 fmul	v7.2s, v16.2s, v7.2s
0x1845990b8 movi	v16.2d, #0000000000000000
0x1845990bc fminnm	h0, h0, h16
0x1845990c0 fcvt	h5, s5
0x1845990c4 fcvt	s5, h5
0x1845990c8 fmul	v7.2s, v24.2s, v7.s[0]
0x1845990cc fcvtn	v7.4h, v7.4s
0x1845990d0 fsub	v7.4h, v7.4h, v6.4h
0x1845990d4 ldr	q8, [sp, #16]
0x1845990d8 fmla	v6.4h, v7.4h, v8.h[0]
0x1845990dc ldr	q7, [sp, #64]
0x1845990e0 fmul	s5, s7, s5
0x1845990e4 fmul	v7.4h, v6.4h, v6.4h
0x1845990e8 faddp	h7, v7.2h
0x1845990ec movi	d16, #0000000000000000
0x1845990f0 mov	v16.h[0], v7.h[0]
0x1845990f4 fcvt	h5, s5
0x1845990f8 fadd	h0, h0, h5
0x1845990fc frsqrte	v5.4h, v16.4h
0x184599100 fmul	v7.4h, v5.4h, v5.4h
0x184599104 frsqrts	v7.4h, v16.4h, v7.4h
0x184599108 fmul	v5.4h, v7.4h, v5.4h
0x18459910c fmul	v7.4h, v5.4h, v5.4h
0x184599110 frsqrts	v7.4h, v16.4h, v7.4h
0x184599114 fmul	v5.4h, v5.4h, v7.4h
0x184599118 fmul	v5.4h, v6.4h, v5.h[0]
0x18459911c fcvtl	v5.4s, v5.4h
0x184599120 rev64	v5.2s, v5.2s
0x184599124 ldr	q6, [sp, #32]
0x184599128 fmul	v6.2s, v6.2s, v5.2s
0x18459912c rev64	v6.2s, v6.2s
0x184599130 ldr	d7, [sp, #88]
0x184599134 fmla	v6.2s, v5.2s, v7.2s
0x184599138 fmov	h5, w8
0x18459913c fmul	h0, h0, h5
0x184599140 fcvtzs	w11, h0
0x184599144 fcvtn	v0.4h, v6.4s
0x184599148 dup	v5.4h, w8
0x18459914c fmul	v0.4h, v0.4h, v5.4h
0x184599150 mov	v0.s[1], v14.s[0]
0x184599154 fmaxnm	v0.4h, v0.4h, v13.4h
0x184599158 mov	v0.s[1], v14.s[0]
0x18459915c fminnm	v0.4h, v0.4h, v15.4h
0x184599160 fcvtl	v0.4s, v0.4h
0x184599164 fcvtzs	v0.4s, v0.4s
0x184599168 str	b0, [sp, #110]
0x18459916c mov	s0, v0.s[1]
0x184599170 stur	b0, [sp, #111]
0x184599174 cmn	w11, #8, lsl #12                // =32768
0x184599178 csel	w11, w11, w9, gt
0x18459917c ldrh	w12, [sp, #110]
0x184599180 cmp	w11, w10
0x184599184 csel	w11, w11, w10, lt
0x184599188 ldr	d0, [sp, #96]
0x18459918c fadd	v3.2s, v3.2s, v0.2s
0x184599190 strh	w11, [x2]
0x184599194 strh	w12, [x2, #2]
0x184599198 add	x2, x2, #4
0x18459919c sub	w1, w1, #1
0x1845991a0 cbnz	w1, #-680
0x1845991a4 ldp	d9, d8, [sp, #160]
0x1845991a8 ldp	d11, d10, [sp, #144]
0x1845991ac ldp	d13, d12, [sp, #128]
0x1845991b0 ldp	d15, d14, [sp, #112]
0x1845991b4 add	sp, sp, #176
0x1845991b8 ret
0x1845991bc pacibsp
0x1845991c0 stp	x24, x23, [sp, #-64]!
0x1845991c4 stp	x22, x21, [sp, #16]
0x1845991c8 stp	x20, x19, [sp, #32]
0x1845991cc stp	x29, x30, [sp, #48]
