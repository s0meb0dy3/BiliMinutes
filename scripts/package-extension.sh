#!/bin/sh
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
VERSION=$(node -p "require('$ROOT/extension/manifest.json').version")
OUT="${1:-$ROOT/dist/bili-minutes-extension-v$VERSION.zip}"
case "$OUT" in /*) ;; *) OUT="$PWD/$OUT" ;; esac

cd "$ROOT/extension"
npm run build
cd "$ROOT/dist/extension"
# 使用新压缩包，避免旧版的哈希资源残留。
zip -qr "$OUT.tmp.zip" . -x '*.DS_Store' '__MACOSX/*'
mv "$OUT.tmp.zip" "$OUT"

echo "$OUT"
