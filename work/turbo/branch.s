.text
 add x1,x1,#1
 tbz x1,#0,even
 add x2,x2,#2
 b tail
even:
 add x2,x2,#3
tail:
 add x3,x3,x2
 cbnz x1,start
 b .
start:
 b .-32
