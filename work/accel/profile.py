from pathlib import Path
src=Path('milestone/run.mjs').read_text()
a=Path('latency.mjs').read_text()
profile=a[a.index('async function profileCores'):a.index('async function act')].replace('21800','20500')
src=src.replace('  const requests=[];',"""  const log=console.log;
  const file=arg=>'perf/'+name+'-'+arg;
"""+profile+'  const requests=[];')
src=src.replace('    console.log("Launch",','    const profileTask=profileCores();\n    console.log("Launch",').replace("    await wait('home');","    await wait('home');\n    await profileTask;")
Path('accel/profile.mjs').write_text(src)
