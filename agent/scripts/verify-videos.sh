#!/usr/bin/env bash
# 验证 MVP2 的 /videos 上传链路（不涉及浏览器/转写，只验"建视频+传音频+查状态"）。
# 用法：
#   bash agent/scripts/verify-videos.sh [音频文件] [base-url]
#   默认音频 /tmp/bv_audio.m4s，默认 base http://127.0.0.1:3100
# 前提：Postgres 已起（cd agent && docker compose up -d），且后端已在跑（cd agent && npm run dev）。
set -euo pipefail

AUDIO="${1:-/tmp/bv_audio.m4s}"
BASE="${2:-http://127.0.0.1:3100}"

[ -f "$AUDIO" ] || { echo "音频文件不存在：$AUDIO（可用 ffmpeg -f lavfi -i sine=frequency=440:duration=3 -c:a aac /tmp/test.m4a 生成）"; exit 1; }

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
VID=$(curl -sS -X POST "$BASE/videos" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"sourceUrl":"https://www.bilibili.com/video/BV1mRsh6AETT","context":{"bvid":"BV1mRsh6AETT","cid":"43738988856","part":1,"title":"验证-夫妻俩","key":"verify-demo:1"}}' \
  | jget 'd["video"]["id"]')
echo "   videoId = $VID"

echo "== 3. POST /videos/:id/audio 上传 $(basename "$AUDIO") =="
curl -sS -X POST "$BASE/videos/$VID/audio" -H "$AUTH" -H 'Content-Type: audio/mp4' \
  --data-binary @"$AUDIO"; echo

echo "== 4. GET /videos/:id =="
curl -sS "$BASE/videos/$VID" -H "$AUTH"; echo

echo "== 5. GET /videos/:id/transcript（此刻应 409 not_ready）=="
curl -sS -o /tmp/_vt_t.json -w '   HTTP %{http_code}\n' "$BASE/videos/$VID/transcript" -H "$AUTH"; cat /tmp/_vt_t.json; echo

echo "== 完成。videoId=${VID}（可存下来给后续 2-2 转写验证用）=="
