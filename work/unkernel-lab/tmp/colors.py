exec(open('tmp/candidates.py').read().split('if len(sys.argv)>2:')[0])
for g in (0,1):
 for n in (1,2,3,4,5,6,7,8,9,10,11,12):
  for e in (1,2,3,4,5,6,7,8,9,10,11,12):
   add({8:g,10:1,21:g,23:1,36:32,57:3,59:(e<<16)|(n<<8)|2})
for n in (1,2,3,4,5,6,7,8,9,10,11,12):
 add({10:1,23:1,57:3,59:(n<<24)|721154})
Path('tmp/primary-colors.jsonl').write_text('\n'.join(labels)+'\n')
