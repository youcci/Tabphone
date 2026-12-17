#!/bin/zsh
set -eu
umask 077
VIS=1 node milestone/pixels.mjs ms-release >milestone/ms-release.log 2>&1 || { tail -18 milestone/ms-release.log;exit 1; }
python3 milestone/rates.py ms-release
RENDER=1 zsh next/finalcheck.sh >milestone/finalrelease.log 2>&1 || { tail -21 milestone/finalrelease.log; exit 1; }
tail -14 milestone/finalrelease.log
