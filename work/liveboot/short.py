import re,sys
D={}
for l in sys.stdin:
 m=re.match(r"CONST (c\d+) (.+) Some",l)
 if m:
  k,x=m.groups(); D[k]=re.sub(r'Int\((\d+)\)',r'\1',x).replace('Aggregate','').replace('Null','0')
  continue
 m=re.match(r"INS (\d+) Some\((.*?)\) (.*)",l)
 if not m: continue
 n,typ,x=m.groups()
 x=re.sub(r'^(.*?\) |)Call\(Call \{ callee: Air \{ decl: f\d+, op: (.*?)(?:, .*?)? \}, args: (\[.*?\]), fmf.*',r'\2 \3',x)
 x=re.sub(r'Const\((c\d+)\)',lambda m:D.get(m[1],m[1]),x)
 x=re.sub(r'(Inst|Arg)\((\w+)\)',r'\2',x)
 x=re.sub('Some\\((\\d+)\\)',r'\1',x)
 x=re.sub(r', (?:flags|fmf|align|atomic|hints|inbounds): .*?(?=, [ab]: | \}$)','',x)
 x=re.sub(r'\b[a-z_]+: ','',x)
 x=x.replace(' }','').replace(' {','').replace('BinOp ','').replace('Texture(Texture ','').replace('Math(Math ','').replace('ShuffleVector','shuf').replace('ExtractElement','get').replace('InsertElement','set').replace('0, [','[').replace('Float(13312)','0.25').replace('Float(14336)','0.5').replace('Float(15360)','1.0')
 print(n,x[:115])
