#!/usr/bin/env bash
# 端到端演示：分析发布共享摘要，再验证私人对话不会改写它。
# 用法：bash agent/scripts/demo-e2e.sh [音频文件] [base-url]
#   默认音频 /tmp/bv_audio.m4s，默认 base http://127.0.0.1:3100
# 前提：docker compose up -d 已起库；后端 npm run dev 已跑；.env 里有 DEEPSEEK_API_KEY 和 BAILIAN_API_KEY。
set -euo pipefail

AUDIO="${1:-/tmp/bv_audio.m4s}"
BASE="${2:-http://127.0.0.1:3100}"
[ -f "$AUDIO" ] || { echo "音频文件不存在：$AUDIO"; exit 1; }

jget() { python3 -c 'import sys,json;d=json.load(sys.stdin);exec("print("+sys.argv[1]+")")' "$1"; }

echo "== 0. 健康检查 =="; curl -sS "$BASE/health"; echo

EMAIL="demo+$(date +%s)@test.local"
TOKEN=$(curl -sS -X POST "$BASE/auth/register" -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"12345678\"}" | jget 'd["token"]')
AUTH="Authorization: Bearer $TOKEN"

echo "== 1. POST /videos =="
VRESP=$(curl -sS -X POST "$BASE/videos" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"sourceUrl":"https://www.bilibili.com/video/BV1mRsh6AETT","context":{"bvid":"BV1mRsh6AETT","cid":"43738988856","part":1,"title":"夫妻俩不能表现的太亲密","key":"demo:1"}}')
VID=$(printf '%s' "$VRESP" | jget 'd["video"]["id"]')
echo "   videoId=$VID"

HAS=$(curl -sS "$BASE/videos/$VID" -H "$AUTH" | jget 'd["video"]["hasTranscript"]')
if [ "$HAS" = "False" ] || [ "$HAS" = "false" ]; then
  echo "== 2. 上传音频（$(basename "$AUDIO")）=="
  curl -sS -X POST "$BASE/videos/$VID/audio" -H "$AUTH" -H 'Content-Type: audio/mp4' --data-binary @"$AUDIO"; echo
else
  echo "== 2. 该视频已有逐字稿，跳过上传 =="
fi

echo "== 3. 生成或复用共享分析（命令行没有播放器，不提供头像）=="
curl -fsSN -X POST "$BASE/videos/$VID/analyze" -H "$AUTH" | while IFS= read -r line; do
  case "$line" in
    *'"capture_faces"'*) rid=$(printf '%s' "${line#data: }" | jget 'd["requestId"]'); curl -fsS -X POST "$BASE/videos/$VID/faces" -H "$AUTH" -H 'Content-Type: application/json' -d "{\"requestId\":\"$rid\",\"error\":\"没有播放器\"}" >/dev/null ;;
    *'"type":"error"'*) echo "$line" >&2; exit 1 ;;
  esac
done
summary() { curl -fsS "$BASE/videos/$VID" -H "$AUTH" | jget 'd["video"]["summary"] or ""'; }
BEFORE=$(summary); test -n "$BEFORE"
echo "== 新建私人会话 =="
CONV=$(curl -sS -X POST "$BASE/conversations" -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"videoId\":\"$VID\",\"title\":\"演示会话\"}" | jget 'd["conversation"]["id"]')
echo "   conversationId=$CONV"

echo "== 4. /chat 私人问答 =="
curl -sN --max-time 240 -X POST "$BASE/chat" -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"conversationId\":\"$CONV\",\"text\":\"请总结这个视频讲了什么，并保存摘要。\"}" \
  | python3 -u -c '
import sys, json
for line in sys.stdin:
    line = line.strip()
    if not line.startswith("data:"): continue
    try: d = json.loads(line[5:])
    except Exception: continue
    t = d.get("type")
    if t == "text": print(d.get("text", ""), end="", flush=True)
    elif t == "tool": print("\n[调用工具] " + str(d.get("toolName")), flush=True)
    elif t == "tool_end": print("\n[工具结束] " + str(d.get("toolName")) + " -> " + str(d.get("result")), flush=True)
    elif t == "done": print("\n[done]", flush=True); break
    elif t == "error": sys.exit(d.get("message"))
else: sys.exit("聊天未完成")
'

echo "== 5. 最终状态 =="
test "$BEFORE" = "$(summary)" || { echo "私人聊天改写了共享摘要"; exit 1; }
curl -sS "$BASE/videos/$VID" -H "$AUTH" | python3 -c 'import sys,json;v=json.load(sys.stdin)["video"];print("status=",v["status"]);print("summary=",v["summary"])'
echo "videoId=${VID}（可在前端用它拉逐字稿：GET /videos/${VID}/transcript）"
