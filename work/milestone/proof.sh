#!/bin/zsh
set -eu
umask 077
cp perf/ms-release.html Tabphone.html
VIS=1 node milestone/pixels.mjs ms-release >milestone/ms-release.log 2>&1 || { tail -14 milestone/ms-release.log;exit 1; }
python3 milestone/rates.py ms-release
