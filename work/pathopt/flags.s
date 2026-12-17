.text
 mov x0,#0
 mov x2,#0
 mov x3,#0
 mov x4,#0
 mov x6,#0
 mov x23,#0x20000000
 adr x20,compare
 adr x21,logical
 adr x22,packed
 adr x24,loop
loop:
 add x0,x0,#1
 cmp x0,#1024
 br x20
compare:
 adc x2,x2,xzr
 tst x0,#1
 br x21
logical:
 cinc x3,x3,eq
 msr nzcv,x23
 br x22
packed:
 adcs x4,x4,xzr
 subs x5,x0,#1
 adc x6,x6,xzr
 br x24
