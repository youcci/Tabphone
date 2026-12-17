set -eu
zsh milestone/unit.sh
VETRO_JC_ENTRIES=131072 zsh milestone/build.sh jit-index
python3 accel/v.py jit-index,4,96,24 jit-index6,6,96,24 jit-index2,2,96,24 jit-eager,4,48,48
