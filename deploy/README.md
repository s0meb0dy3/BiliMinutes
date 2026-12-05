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

把 `extension/src/api.js` 的 `API_BASE` 改成你的后端地址，并在
`extension/manifest.json` 的 `host_permissions` 中加入你的域名。
