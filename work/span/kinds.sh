set -eu
umask 077
python3 span/why.py
zsh chron/build.sh edgekind
python3 span/follow.py
zsh chron/build.sh aftercall
