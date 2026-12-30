#!/bin/sh
# Compila el receptor del iPhone. Uso: hacer.sh <arm64|x86_64> <destino>. Pide: brew install openssl@3 libplist
set -eu
cd "$(dirname "$0")"
chip=$1 to=$2 brew=$(brew --prefix)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for f in receptor.c uxplay/lib/*.c uxplay/lib/playfair/*.c uxplay/lib/llhttp/*.c; do
  xcrun clang -arch "$chip" -O2 -w -mmacosx-version-min=13.0 -DNOHOLD -DPLIST_210 -DPLIST_230 -Iuxplay/lib -Iuxplay/lib/playfair -Iuxplay/lib/llhttp \
    -I"$brew/include" -I"$brew/opt/openssl@3/include" -c "$f" -o "$work/$(basename "$f" .c).o"
done
# Con lo suyo dentro: quien lo use no tiene por qué tener Homebrew.
xcrun clang -arch "$chip" -mmacosx-version-min=13.0 "$work"/*.o "$brew/lib/libplist-2.0.a" "$brew/opt/openssl@3/lib/libcrypto.a" -framework AudioToolbox -framework CoreFoundation -o "$to"
strip -x "$to" && codesign -f -s - "$to" 2>/dev/null
