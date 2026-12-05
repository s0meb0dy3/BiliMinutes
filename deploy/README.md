# 单机 Docker 部署

服务器目录约定：

```text
/opt/bili-minutes/
├── app/        # 本仓库
├── data/       # 音频、头像
├── backups/    # 数据库和文件备份
└── app/.env    # 生产环境变量，权限 600
```

## 首次部署

```bash
mkdir -p /opt/bili-minutes/data /opt/bili-minutes/backups
chown 1000:1000 /opt/bili-minutes/data

cd /opt/bili-minutes/app
cp deploy/production.env.example .env
chmod 600 .env
docker compose up -d --build
curl http://127.0.0.1:3100/health
```

容器启动时会自动执行数据库迁移。Postgres 不开放主机端口，app 只监听
`127.0.0.1:3100`，公网请求由主机 Nginx 转发。

## 更新

```bash
cd /opt/bili-minutes/app
git pull --ff-only
docker compose up -d --build
docker compose logs --tail=100 app
```

## 常用命令

```bash
docker compose ps
docker compose logs -f app
docker compose restart app
docker compose down
```

`docker compose down` 不会删除 Postgres 数据卷，也不会删除 `../data`。

## Nginx

将 `deploy/nginx/bili-minutes-api.conf` 放到
`/etc/nginx/snippets/bili-minutes-api.conf`，并在现有
`minutes.peteryao.cn` 的 HTTPS server 块中加入：

```nginx
include /etc/nginx/snippets/bili-minutes-api.conf;
```

修改后执行：

```bash
nginx -t
systemctl reload nginx
curl https://minutes.peteryao.cn/api/health
```

## 扩展发布

扩展默认连接生产 API。需要连接本机后端时，手动打开：

```text
chrome-extension://<扩展 ID>/sidepanel.html?local=1
```

打包：

```bash
scripts/package-extension.sh
```

产物位于 `dist/bili-minutes-extension-v<版本号>.zip`。创建 GitHub Release 时，
上传这个 ZIP，并使用 `extension-v<版本号>` 作为标签。
