set -eu
python3 relay/study-summary.py
python3 relay/note.py
python3 relay/post.py stacklink selective
python3 relay/split.py
python3 relay/finish.py
python3 - <<'PY'
from pathlib import Path
src=Path('relay/wait-report.md').read_text()
result="""Most of the waits were in the guest's wait-for-interrupt path. A smaller share occurred when a worker had reached the end of the coordinator's current execution budget. Increasing that budget alone is unlikely to remove the observed delays. These counts do not imply that interrupt waits themselves can be skipped. Advancing a sleeping core while other cores still have instructions to execute can change guest scheduling and timer delivery."""
s=src.replace('PROFILING_RESULT',result)
assert 'PROFILING_RESULT' not in s
Path('relay/study.md').write_text(s)
PY
python3 relay/docs.py
cmp Tabphone.html stretch/stacklink.html
cmp relay/phase-stacklink/Tabphone.html Tabphone.html
grep -q 'worker and GPU timing' relay/stacklink-post.log
node --check app/measure.mjs
zsh relay/ship.sh --publish
