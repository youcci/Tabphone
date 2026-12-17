import json
s=[json.loads(l[8:]) for l in open("liveboot/first.log") if l.startswith('INSPECT {') and '"f":' in l][-1]
with open("liveboot/constants.txt","w") as w:
 for k,n in [('v',64),('f',72)]:
  print("META",n,' '.join(','.join(map(str,row)) for row in s[k]),file=w)
