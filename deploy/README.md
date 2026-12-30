# 单机 Docker 部署

本页适用于使用自己服务器和密钥的部署者。直接使用官方服务请看[插件安装](../README.md#安装与使用)。本地开发请看[开发指南](../docs/development.md)。

## 首次部署

服务器准备 Docker 和 Docker Compose，在终端执行以下命令。

```bash
git clone https://github.com/s0meb0dy3/BiliMinutes.git
cd BiliMinutes
cp deploy/production.env.example .env
chmod 600 .env
```

在 `.env` 填写正式的 `DEEPSEEK_API_KEY` 和 `BAILIAN_API_KEY`。分别运行 `openssl rand -hex 32` 为 `JWT_SECRET` 和 `POSTGRES_PASSWORD` 生成不同的值。确认 `BILI_DATA_DIR` 指向持久化媒体目录。

```bash
docker compose up -d --build
curl -f http://127.0.0.1:3100/health
```

容器启动时自动迁移数据库。默认只有应用端口绑定本机，PostgreSQL 只在容器网络内可访问。服务就绪后，将域名的 HTTPS `/api/` 路径转发到 `http://127.0.0.1:3100/`。参考 [Nginx 配置](nginx/bili-minutes-api.conf)设置 SSE、音频上传和超时。

## 构建配套扩展

在装有 Node.js 24 的开发机上，使用与后端相同版本的代码。将示例地址换成自己的 HTTPS API 地址，在仓库根目录执行以下命令。

```bash
npm --prefix extension ci
VITE_API_BASE=https://your-domain.com/api npm run release
```

命令只在本地生成 `dist/extension` 和 ZIP。打开 `chrome://extensions`，开启开发者模式，点击「加载已解压的扩展程序」，选择 `dist/extension`。

## 上线顺序

1. 完成[回归测试与 CI](../docs/development.md#回归测试与-ci)、真实 E2E 和人工验收。确认后端与扩展版本一致。
2. **更新前备份数据库和媒体目录**，确认生产密钥、旧版本和备份可用。旧扩展不支持一次性音频请求，跨版本更新前通知用户同步升级。
3. 在服务器执行下方更新命令，查看迁移日志，等待 `/health` 返回 200。
4. 用正式扩展验证新视频上传、转写、总结、问答和画面回传，再发布 ZIP。

## 更新命令

从旧库升级时，[迁移 0003](../agent/drizzle/0003_unique_user_video.sql) 会合并同一账号在同一视频下的重复会话。[迁移 0004](../agent/drizzle/0004_video_chapters.sql) 和[迁移 0005](../agent/drizzle/0005_summary_highlights.sql) 保留旧总结，不自动补章节或核心看点。请先完成[上线前备份](#上线顺序)。

```bash
git pull --ff-only
docker compose up -d --build
docker compose logs --tail=100 app
curl -f http://127.0.0.1:3100/health
```

`docker compose down` 会保留数据库卷和挂载的媒体目录。不要在生产环境用 `down -v` 删除数据卷。
