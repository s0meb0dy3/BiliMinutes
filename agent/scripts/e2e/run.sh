#!/usr/bin/env bash
# 每次使用新的项目名，清理时不会碰到 DEV 或其他测试的卷。
set -euo pipefail
cd "$(dirname "$0")/../.."
test -r "$HOME/.config/bili-minutes/dev.env" || { echo '缺少 dev.env，请先配置 DEV'; exit 1; }
npm --prefix ../extension run build:e2e
project="bili-minutes-e2e-$(openssl rand -hex 6)"
report="../artifacts/e2e/$(date +%Y%m%d-%H%M%S)-${project##*-}"
mkdir -p "$report"
echo "测试记录：$report"
password=$(openssl rand -hex 16)
secret=$(openssl rand -hex 32)
mode=${1:-}
compose() {
  env -i PATH="$PATH" HOME="$HOME" POSTGRES_USER=postgres POSTGRES_DB=postgres POSTGRES_PASSWORD="$password" \
    JWT_SECRET="$secret" E2E_MODE="$mode" docker compose --env-file /dev/null -p "$project" \
    -f ../compose.base.yaml -f ../compose.e2e.yaml "$@"
}
cleanup() {
  compose stop app || true
  compose logs --no-color --no-log-prefix app >"$report/server.log" || true
  compose down --volumes --rmi local
}
trap cleanup EXIT
compose up --build -d --wait --wait-timeout 90
port=$(compose port postgres 5432 | cut -d: -f2)
export DATABASE_URL="postgres://postgres:$password@127.0.0.1:$port/postgres"
E2E_APP_ID=$(compose ps -q app)
export E2E_APP_ID
node scripts/e2e/test.mjs "$report" "$mode"
