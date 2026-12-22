#!/bin/sh
set -eu

# 单机部署在容器启动时自动迁移，保证更新后不需要额外执行命令。
node --input-type=module -e 'import { checkServerConfig } from "./src/config.ts"; checkServerConfig()'
echo "运行数据库迁移..."
npm run db:migrate

echo "启动 Bili Minutes 后端..."
exec node "$@" src/server.ts
