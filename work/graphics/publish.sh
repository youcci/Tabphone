#!/bin/zsh
set -eu
python3 graphics/timings.py
cmp perf/release.html Tabphone.html
cp perf/release-backhome.png ../outputs/Tabphone-Home.png
chmod 600 ../outputs/Tabphone-Home.png
zsh deliver.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
zsh next/verify.sh
