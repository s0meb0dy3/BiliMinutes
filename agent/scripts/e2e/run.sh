#!/usr/bin/env bash
# 从 agent/ 运行；只使用独立容器，绝不连接 .env 里的数据库。
set -euo pipefail
cd "$(dirname "$0")/../.."
export BILI_TEST_ENV="$HOME/.config/bili-minutes/dev.env"
test -r "$BILI_TEST_ENV" || { echo "缺少测试配置：$BILI_TEST_ENV"; exit 1; }
npm --prefix ../extension run build:e2e
report="../artifacts/e2e/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$report"
echo "测试记录：$report"
password=$(openssl rand -hex 16)
container=$(docker run -d --rm -p 127.0.0.1::5432 -e POSTGRES_PASSWORD="$password" postgres:17)
cleanup() {
  if [[ -n ${backend:-} ]]; then
    kill "$backend" 2>/dev/null || true
    # 等待后端把最后一批观测发送到 Langfuse。
    wait "$backend" 2>/dev/null || true
  fi
  docker rm -f "$container" >/dev/null
}
trap cleanup EXIT
for attempt in {1..60}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 0.5
done
port=$(docker port "$container" 5432/tcp | cut -d: -f2)
export DATABASE_URL="postgres://postgres:$password@127.0.0.1:$port/postgres"
npm run db:migrate

# 隔离生产配置，只有后端读取模型密钥。端口冲突时退出，不复用已有后端。
env -i PATH="$PATH" BILI_TEST_ENV="$BILI_TEST_ENV" E2E_MODE="${1:-}" DATABASE_URL="$DATABASE_URL" DATA_DIR="$report/data" PORT=3101 \
  JWT_SECRET="$(openssl rand -hex 32)" node --import ./scripts/e2e/requests.mjs src/server.ts >"$report/server.log" 2>&1 &
backend=$!
for attempt in {1..40}; do
  kill -0 "$backend"
  if [[ -f "$report/server.log" ]] && grep -q '服务已启动' "$report/server.log"; then break; fi
  sleep 0.25
done
grep -q '服务已启动' "$report/server.log"
node scripts/e2e/test.mjs "$report" "${1:-}"
