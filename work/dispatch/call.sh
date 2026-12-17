set -eu
umask 077
python3 - <<'PY'
from pathlib import Path
exec(Path('chron/stats.py').read_text().split('code=Path')[0])
src=Path('ahead/sample.py').read_text().replace('&&bb.max_steps()!=0','&&bb.pc==0x1845bb5f8').replace('bb.max_steps()as i32','1').replace('32749','173').replace('i64_const((bb.pc & 0x0fff_ffff_ffff)as i64)','local_get(gpr_local(30)).i64_const(0xfff_ffff_ffff).op(op::I64_AND)')
exec(src)
PY
zsh chron/build.sh lumacall
python3 - <<'PY'
from pathlib import Path
exec(Path('ahead/app.py').read_text().replace("'ahead'","'lumacall'").replace('ahead/phase.mjs','dispatch/lumacall.mjs'))
PY
