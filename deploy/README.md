# 单机 Docker 部署

## 准备

需要 Docker 和 Docker Compose。

```bash
git clone https://github.com/s0meb0dy3/BiliMinutes.git
cd BiliMinutes
cp deploy/production.env.example .env
chmod 600 .env
```

编辑 `.env`，至少填写：

- `DEEPSEEK_API_KEY`
- `BAILIAN_API_KEY`
- `JWT_SECRET`
- `POSTGRES_PASSWORD`

## 启动

```bash
docker compose up -d --build
curl http://127.0.0.1:3100/health
```

容器启动时会自动执行数据库迁移。Postgres 不开放主机端口，app 只监听
`127.0.0.1:3100`，公网请求由 Nginx 或 Caddy 转发。

## 更新

```bash
git pull --ff-only
docker compose up -d --build
docker compose logs --tail=100 app
```

`docker compose down` 不会删除 Postgres 数据卷，也不会删除 `data/` 目录。

## 反向代理

把域名反向代理到：

```text
http://127.0.0.1:3100
```

SSE 和音频上传的 Nginx 配置示例见 `deploy/nginx/bili-minutes-api.conf`。

## 扩展连接

本地验收用 `npm run dev` 和 `dist/extension-local`，测试密钥仅存放在 `~/.config/bili-minutes/dev.env`。
正式打包在仓库根目录执行 `npm --prefix extension ci`、`npm run release`。自部署时改用
`VITE_API_BASE=https://your-domain.com/api npm run release`。该命令只生成 `dist/extension` 和 ZIP，不会连接服务器部署。

请使用 Node.js 24，将示例地址换成自己的 HTTPS API 地址。打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择 `dist/extension`，而不是源码目录 `extension`。

## 上线顺序

1. `npm test` → `npm run test:e2e` → 使用 DEV 插件人工验收，确认后再提交、推送。
2. 使用同一版本的后端和扩展，先备份生产数据库和媒体目录，确认服务器 `.env` 已填写正式密钥。
3. 旧扩展不支持新版一次性音频请求。安排升级窗口并通知用户，或先完成兼容改造；不要直接覆盖正在使用的旧服务。
4. 按上面的更新步骤部署后端，检查迁移和 `/health`，用正式包验证新视频上传、问答和画面回传，成功后再发布 ZIP。
