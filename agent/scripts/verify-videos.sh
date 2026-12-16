#!/usr/bin/env bash
# 校验视频创建和无任务上传拒绝，不调用模型。参数为后端地址。
set -euo pipefail
BASE="${1:-http://127.0.0.1:3100}"

jget() { python3 -c 'import sys,json;d=json.load(sys.stdin);exec("print("+sys.argv[1]+")")' "$1"; }

echo "== 0. 健康检查 =="
curl -sS "$BASE/health"; echo

EMAIL="verify+$(date +%s)@test.local"
echo "== 1. 注册 $EMAIL =="
TOKEN=$(curl -sS -X POST "$BASE/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"12345678\"}" | jget 'd["token"]')
echo "   token 长度 ${#TOKEN}"
AUTH="Authorization: Bearer $TOKEN"

echo "== 2. POST /videos（建/复用）=="
VID=$(curl -sS -X POST "$BASE/videos" -H "$AUTH" -H 'X-Bili-Api: 2' -H 'Content-Type: application/json' \
  -d '{"sourceUrl":"https://www.bilibili.com/video/BV1mRsh6AETT","context":{"bvid":"BV1mRsh6AETT","cid":"43738988856","part":1,"title":"验证-夫妻俩","key":"BV1mRsh6AETT:43738988856"}}' \
  | jget 'd["video"]["id"]')
echo "   videoId = $VID"

echo "== 3. 未收到 need_audio 时拒绝上传 =="
status=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE/videos/$VID/audio" -H "$AUTH" -H 'Content-Type: audio/mp4' --data-binary 'test')
test "$status" = 403
echo "通过：HTTP $status"
