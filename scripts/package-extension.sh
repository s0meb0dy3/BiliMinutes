#!/bin/sh
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
VERSION=$(node -p "require('$ROOT/extension/manifest.json').version")
OUT="$ROOT/dist/bili-minutes-extension-v$VERSION.zip"

mkdir -p "$ROOT/dist"
cd "$ROOT/extension"
zip -qr "$OUT" . -x '*.DS_Store' '__MACOSX/*'

echo "$OUT"
