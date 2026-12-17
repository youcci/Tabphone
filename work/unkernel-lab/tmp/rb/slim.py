import re,sys,struct
for name in sys.argv[1:]:
 d={}
 for line in open(name):
  if line.startswith('C '):
   _,k,v=line.strip().split(' ',2)
   if v.startswith('Float('):
    bits=int(v[6:-1])
    v=str(struct.unpack('<f',struct.pack('<I',bits))[0] if bits>65535 else struct.unpack('<e',struct.pack('<H',bits))[0])
   if v.startswith('Int('): v=v[4:-1]
   d[k]=v
  if line.startswith('INS '):
   s=re.sub(r'^INS (\d+) Some\(.*?\) ',r'\1 ',line.strip())
   s=re.sub(r'(, )?(?:flags: IntFlags\(\d+\)|fmf: FastMath\(\d+\)|inbounds: (true|false))','',s)
   s=re.sub(r'(?:Inst|Arg)\(([ia]\d+)\)',r'\1',s)
   s=re.sub(r'Const\((c\d+)\)',lambda m:d[m[1]],s)
   s=re.sub(r'Call\(Call \{ callee: .+?(?:f: |op: Float \{ op: )(\w+),.*?args: ',r'\1 ',s)
   s=re.sub(r'Call\(Call \{ callee: .+?Convert.*?args: ',r'Convert ',s)
   s=re.sub(r', (tail|align|hints): .*','',s)
   s=re.sub(r'Some\((\d+)\)',r'\1',s)
   s=re.sub(r'BinOp \{ op: (\w+), a: (.*), b: (.*) \}',r'\1 \2 \3',s)
   s=re.sub(r'(?:value|vec|base|ptr|elt|idx|incoming): ','',s)
   s=re.sub(r'Gep \{ src_ty: t\d+, (.*?), indices: ',r'Gep \1 ',s)
   print(s)
