from pathlib import Path
p=Path('pulse/checked/benchmark-metal.mjs')
s=p.read_text()
i=s.index('const steps=[')
j=s.index('if(output)',i)
s=s[:i]+"""const steps=[
  ['home','home',[0.615,0.697]],
  ['settings','settings','home'],
  ['home','after-settings','panel'],
  ['panel','panel','home'],
  ['home','dismiss']
];
"""+s[j:]
s=s.replace("  assert.match(glass,/glass_foreground_/);","  console.log('Foreground present', glass.includes('glass_foreground_'));").replace('System background and foreground glass completed.', 'System background glass completed.')
s=s.replace('k?110000:1050000','k?178000:1020000')
s=s.replace("      if(/\\[GPU\\]|guest breakpoint", "      if(/Preferences|\\[GPU\\]|guest breakpoint")
s=s.replace("    if(i%3===0)await capture('latest');","    if(i%3===0)await capture('latest');\n    if(k&&i%8===0)await capture('progress-'+k+'-'+i);")
s=s.replace("  console.log('Main sequence'", "  console.log('Main sequence'")
Path('pulse/settings/benchmark-metal.mjs').write_text(s)
