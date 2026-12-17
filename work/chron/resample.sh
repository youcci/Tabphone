set -eu
umask 077
python3 - <<'PY'
from pathlib import Path
exec(Path('chron/stats.py').read_text().split('code=Path')[0])
exec(Path('ahead/sample.py').read_text())
PY
zsh chron/build.sh revision
python3 - <<'PY'
from pathlib import Path
exec(Path('ahead/app.py').read_text().replace("'ahead'","'revision'").replace('ahead/phase.mjs','chron/profile.mjs'))
PY
