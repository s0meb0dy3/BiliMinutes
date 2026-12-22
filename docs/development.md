# Bili Minutes 开发指南

[首页](../README.md) · [系统架构](architecture.md) · [人工验收](#人工验收) · [自部署与升级](../deploy/README.md)

日常开发用 DEV 插件，改完先跑 `npm test`。涉及视频、模型或媒体传输时再跑真实 E2E，最后用 DEV 插件人工验收。合并后按[上线顺序](../deploy/README.md#上线顺序)发布。

| 环境 | 扩展目录 | 后端 | 数据 |
|---|---|---|---|
| DEV | `dist/extension-local` | `127.0.0.1:3100` | 持久化，数据库端口 5433 |
| E2E | `dist/extension-e2e` | `127.0.0.1:3101` | 独立临时库，用完销毁 |
| 生产 | `dist/extension` | 默认 `https://minutes.peteryao.cn/api` | 线上数据库 |

三套环境共用 [Compose 基础配置](../compose.base.yaml)和 Node 24 镜像。DEV、E2E 使用独立项目，不读取仓库根目录的生产 `.env`。开发版和正式版可以同时安装，账号和历史分开。

## 本地开发

在 macOS 或 Linux 上准备 Node.js 24、Docker Compose 2.24 以上版本和 Chrome。首次在仓库根目录执行以下命令。

```bash
npm run setup
mkdir -p ~/.config/bili-minutes
cp -n agent/.env.example ~/.config/bili-minutes/dev.env
chmod 600 ~/.config/bili-minutes/dev.env
```

1. 在 `~/.config/bili-minutes/dev.env` 填写测试用 `DEEPSEEK_API_KEY`、`BAILIAN_API_KEY`，用 `openssl rand -hex 32` 的输出设置 `JWT_SECRET`。密钥只放在后端。
2. 启动 Docker，运行 `npm run dev`。在 `chrome://extensions` 开启开发者模式，加载 `dist/extension-local`，认准橙色 **DEV** 标识并注册本地账号。
3. 后端在容器内监听源码，前端由本机 Vite 构建。前端改动后在 Chrome 重新加载扩展。日志见 `docker logs -f bili-minutes-dev-app-1` 和 `artifacts/dev/vite.log`。
4. `npm run stop` 停止 DEV，保留数据库和 `artifacts/dev/data/` 中的媒体。修改依赖、迁移或密钥后运行 `npm run stop && npm run dev`。

容器无法直连模型时，可为 DEV 和 E2E 创建 `~/.config/bili-minutes/docker.env`。下面以 Docker Desktop 访问宿主机的可信代理为例。修改后重启 DEV。

```dotenv
NODE_USE_ENV_PROXY=1
HTTPS_PROXY=http://host.docker.internal:7890
NO_PROXY=localhost,127.0.0.1,postgres,app
```

## 回归测试与 CI

向 `main` 提交或更新 PR、推送到 `main` 时，[GitHub Actions](../.github/workflows/ci.yml) 自动运行以下检查。失败日志在 PR 的 **Checks** 中。CI 不调用付费模型，不访问开发库或生产库，也不部署。

| 本地复跑 | 检查内容 |
|---|---|
| `npm test` | 前后端类型、回归测试、Chromium 加载扩展并模拟后端响应 |
| `node --test scripts/compose.test.mjs` | 三套环境的配置隔离 |
| `npm run test:db` | 临时 PostgreSQL 17 升级、健康检查、重复迁移和分析发布 |
| `npm run release` | 构建正式扩展，CI 另用 `unzip -tq` 校验 ZIP |
| `docker build --tag bili-minutes:ci ./agent` | 构建后端镜像 |

### 真实视频测试

`npm run test:e2e` 在 3101 启动临时后端，用两个独立 Chromium 配置注册账号并分析[同一视频](https://www.bilibili.com/video/BV1mRsh6AETT/)，检查共享转写、会话隔离、翻译缓存和播放跳转。无需日常浏览器登录态。结束后清理临时容器和数据，截图与日志在 `artifacts/e2e/`。

**E2E、真实转写和 DEV 中的模型请求会产生费用。** DEV 和 E2E 可同时运行，共用测试密钥。

| 按需运行 | 用途 |
|---|---|
| `bash agent/scripts/e2e/run.sh 412` | 模拟服务端核验故障，检查浏览器核验和账号隔离 |
| `npm --prefix agent run test:frames` | 检查独立采帧，无模型调用 |
| `node agent/scripts/e2e/audio.mjs --decode` | 用本机 FFmpeg 检查游客音轨时长，无模型调用 |
| `node --env-file="$HOME/.config/bili-minutes/dev.env" agent/scripts/e2e/asr.mjs --text` | 对比两档音质的转写结果 |

## 人工验收

用 DEV 插件选两个视频和两个账号。[27 个候选样本](../agent/scripts/e2e/video-samples.csv)供手动选用，未逐一验证可用性。

- **转写与总结**。先读逐字稿，再等总结和人物信息。搜索原文后切到总结，点「看原文」核对章节起点和阅读位置。再次打开应复用已有资料。
- **切换与中断**。换分 P 或关闭 B 站后仍能读原会话。上传中断后打开原视频重试，确认没有误用当前网页。断网恢复后应自动刷新状态。
- **问答与引用**。核对原文和画面跳转。在 A 生成回答时切到 B 输入草稿，再回到 A。回答继续生成，草稿和引用各自保留。
- **账号隔离**。重开侧栏应恢复有效会话。另一窗口退出时旧工作区同步清空。删除自己的会话后，另一账号仍可复用视频资料，看不到私人消息。

## 服务端切换模型

在本机 `dev.env` 或服务器 `.env` 中按任务选择模型。默认配置如下。

```dotenv
CHAT_MODEL=deepseek:deepseek-flash
ANALYSIS_MODEL=deepseek:deepseek-flash
TRANSLATION_MODEL=deepseek:deepseek-flash
ASR_MODEL=bailian:qwen-audio-3.1-asr-flash-filetrans
```

[语言模型](../agent/src/ai/models.ts)支持 pi-ai 目录中的 DeepSeek 和 OpenAI 型号。问答需要工具调用，分析还需要图片输入，翻译需要 JSON 输出。例如仅更换问答时，设置 `CHAT_MODEL=openai:gpt-4.1-mini` 和 `OPENAI_API_KEY`。联网搜索另需 `TAVILY_API_KEY`。

[转写](../agent/src/ai/asr/index.ts)可直接切换兼容百炼文件转写协议的型号，其他协议需新增适配器。修改后重启 DEV，生产执行 `docker compose up -d --force-recreate app`。切换只影响新调用，已有缓存继续复用。

## Langfuse 云端观测

在后端配置同一项目的 `LANGFUSE_BASE_URL`、`LANGFUSE_PUBLIC_KEY` 和 `LANGFUSE_SECRET_KEY`，重启后按 **Environment** 筛选 `development`、`e2e` 或 `production`。缺少任一密钥时不追踪。

按 **Tags** 找 `chat`、`analysis`、`translation` 或 `vision`。`chat.turn` 用会话 ID 作为 Session，`video.analyze` 和 `video.translate` 可按视频 ID 关联。环境筛选不隔离成员权限或用量，追踪可能包含对话、逐字稿和原始画面。
