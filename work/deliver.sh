#!/bin/zsh
set -eu
./make-source.sh
cp Tabphone.html 'Open Tabphone.command' ../outputs/
(
 cd release
 /usr/bin/zip -q -r -X ../package-tmp.zip Tabphone -x '*/node_modules/*' '*/target/*' '*.DS_Store' '*/Tabphone.html' '*/.git/*'
)
mv package-tmp.zip ../outputs/Tabphone-source.zip
unzip -tq ../outputs/Tabphone-source.zip
ls -lh ../outputs
