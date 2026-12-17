.text
 adr x28,loop
loop:
 tbz x19,#0,skip
 mov x9,x1
 ldp x4,x5,[x9],#16
 ldr x6,[x9]
 ldp x10,x11,[x9,#8]
 add x6,x6,x5
 stur x6,[x9,#-8]
skip:
 add x7,x7,x3
 sub x19,x19,#1
 cbz x19,end
 br x28
end:
 b .
