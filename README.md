# Bili Minutes

把 B 站视频变成可阅读、可提问的 Minutes。

![Bili Minutes 使用界面](docs/images/readme-preview.png)

## 功能

- **一键生成 Minutes**：识别当前 B 站视频，后台生成逐字稿、说话人和总结
- **逐字稿**：按说话人分段，切换双语时保留阅读位置。手动滚动会暂停跟随，点「回到播放位置」恢复跟读。
- **本地搜索**：在转写页输入关键词，按 Enter / Shift+Enter 切换下一处、上一处，Esc 清空。搜索不会调用模型。
- **划词追问**：拖选逐字稿文字，点「引用追问」，确认引文后输入问题并发送。选中文字不会自动提问。
- **章节导航**：点章节标题或时间戳跳转播放；点「看原文」只定位并高亮对应的句子，不改变播放进度。关闭视频页后也能查阅已有原文。
- **视频总结**：点「复制笔记」复制摘要和带时间戳的章节目录。
- **视频对话**：按关键词、时间或句子查阅逐字稿。侧栏显示实际查阅范围，回答下方的「引用原文」可展开核对、点击跳转。只为本轮工具返回的句子生成引用按钮，引用存在不等于模型解释一定正确。
- **画面问答**：在当前视频页提问「这里的板书是什么意思？」或「第 63 秒有什么？」。输入框上方的「关联视频」默认开启，可在发送前关闭。开启后会发送提问时的播放位置；支持图片输入的问答模型可按需查看视频原帧，每次取 1～3 张。点击缩略图跳转播放。
- **播放联动**：点击逐字稿句子，跳到视频对应位置并高亮
- **资料复用**：同一个视频的分析结果会被复用，不需要重复生成

## 怎么使用

有两种用法，按需选一种：

### 方式一：直接安装 Release 里的扩展

不需要自己部署后端，安装后直接连官方服务。

1. 从 [Releases](https://github.com/s0meb0dy3/BiliMinutes/releases/latest) 下载最新的扩展 ZIP 并解压。
2. 打开 `chrome://extensions`，开启右上角的「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择解压后的文件夹。
4. 打开 B 站视频页，点击工具栏里的 Bili Minutes 图标。
5. 首次使用先注册或登录，然后点击 **Minutes it!**。

### 方式二：自己部署后端和扩展

如果想用自己的 Key 和服务器，需要先部署后端，再安装指向自己后端的扩展。

**第 1 步：启动后端**

```bash
git clone https://github.com/s0meb0dy3/BiliMinutes.git
cd BiliMinutes
cp deploy/production.env.example .env
```

在 `.env` 中至少填写：

- `DEEPSEEK_API_KEY`
- `BAILIAN_API_KEY`
- `JWT_SECRET`
- `POSTGRES_PASSWORD`

然后启动：

```bash
docker compose up -d --build
```

服务默认只监听 `127.0.0.1:3100`。公网部署时，用 Nginx 或 Caddy 把域名反向代理到 `127.0.0.1:3100` 即可。

**第 2 步：安装扩展并连到你的后端**

正式版默认连接官方服务。自部署时指定自己的 HTTPS API 地址，构建会自动生成相应的域名权限。使用 Node.js 24，在仓库根目录执行：

```bash
npm --prefix extension ci
VITE_API_BASE=https://your-domain.com/api npm run release
```

打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择 **`dist/extension`**，不要选择源码目录 `extension`。注册或登录后即可使用。

两种方式下，生成过程中都可以先切到「聊天」提问，不需要等总结完成。

## 本地开发与验收

日常测试请加载 **`dist/extension-local`**，在 Chrome 中认准 **Bili Minutes DEV** 和橙色 DEV 标识。开发版和正式版可同时安装，账号、历史和令牌互不通用。两者都不再支持 `?local=1` 切换地址。

| 用途 | 构建目录 | 后端 | 数据 |
|---|---|---|---|
| 自己在 Chrome 试用 | `dist/extension-local` | `127.0.0.1:3100` | 持久化 `bili-minutes-dev_pgdata`，数据库端口 5433 |
| 自动化回归 | `dist/extension-e2e` | `127.0.0.1:3101` | 独立临时数据库，结束后销毁 |
| 正式发布 | `dist/extension` | 默认 `https://minutes.peteryao.cn/api` | 线上数据库 |

首次配置（macOS/Linux，Node.js 24、Docker Compose、Chrome）：

```bash
npm run setup
mkdir -p ~/.config/bili-minutes
cp -n agent/.env.example ~/.config/bili-minutes/dev.env
chmod 600 ~/.config/bili-minutes/dev.env
```

在 `~/.config/bili-minutes/dev.env` 填写测试用 `DEEPSEEK_API_KEY`、`BAILIAN_API_KEY`，并用 `openssl rand -hex 32` 的输出设置独立的 `JWT_SECRET`。不要把密钥写进扩展或 `VITE_*`。生产 Docker 的 `.env` 由部署者另行配置。

启动 Docker 后，在仓库根目录执行 `npm run dev`。第一次到 `chrome://extensions` 加载 `dist/extension-local`，注册本地账号。后端代码变更自动重启，前端构建后在 Chrome 点扩展的重新加载按钮。日志在 `artifacts/dev/`。`npm run stop` 停止本地服务和监听，保留数据；修改密钥后执行 `npm run stop && npm run dev`。

## 切换视频与恢复

- 切换浏览器标签页、分 P 或关闭 B 站页面，不会把侧栏切到另一个会话。播放位置与阅读的视频不匹配时，仍可阅读已有资料、用原文提问；点「打开原视频」恢复播放关联。
- 切换转写、总结、聊天时保留搜索定位。切换历史会话时，正在生成的回答和未发送的草稿保留在原会话，直到关闭侧栏。点「停止」或关闭侧栏会中断私人回答；未发送的草稿不写入数据库。
- 音频尚未获取完就关闭原页，可能需要重新打开原视频并点「重试」。服务器已经收到完整音频后，转写和总结可以继续；需要浏览器采帧的步骤可能跳过。断网时会重试读取状态，不会重复提交付费任务。

## 共享范围与升级

人物识别与画面问答通过独立视频元素解码，不暂停或跳转主播放器。采集的是游客可播放的原视频，不包含网页、弹幕或播放器控件。采帧会额外消耗流量，失败时不会改用主播放器。关闭「关联视频」只影响私人问答，不影响独立的公共人物分析。

问答原帧会发送给后端和所选视觉模型，私人聊天历史只保存预览图和时间。若启用 Langfuse，追踪也可能包含原帧。纯文本问答模型只能读取播放位置和文本资料。

迁移 `0004` 为视频增加可空的 `chapters` 字段。新分析在提交总结时一起生成章节，播放时间取自逐字稿。已有总结继续复用，不会自动重跑模型或补生成章节。

只处理允许使用、游客可完整播放的普通 B 站视频。服务端核对 BV、分 P、播放限制和音轨时长，确认后按视频共享，缓存核验结果 5 分钟。明确受限时拒绝新建。游客可播放不代表获得版权许可。

每个 BV:CID 只保存一份逐字稿、译文、总结、章节和说话人信息。不同分 P 分开处理，私人问答和问答画面按账号隔离。删除会话不删除共享资料。

服务端遇到 412 等网络故障时，30 秒内不重复请求该视频。已有会话可继续阅读；新账号由扩展不带 Cookie 查询游客资料，后端校验分 P、播放限制和时长后建立会话，复用同一份资料。浏览器结果不写入服务端的公开性缓存，不能覆盖已有资料，也不能独立证明音频来源。

音频默认选不低于 64 kbps 的最低 AAC 档，开发者可用 `VITE_AUDIO_QUALITY=high npm --prefix extension run build:local` 选择最高档。服务器按文件流上传百炼，不把目录级上传凭证交给插件。

升级请先备份数据库。迁移 `0003` 会把同一用户、同一视频的历史消息归入最近使用的会话，再创建唯一索引。本机执行 `npm run dev` 和生产 Docker 启动时分别自动迁移各自的库。**扩展和后端需配套更新**：上传音频现在要求服务器发出的一次性请求标识，旧扩展无法上传新音频。

## 服务端切换模型

本地在 `~/.config/bili-minutes/dev.env`、生产在服务器 `.env` 中按任务指定 `服务商:模型名`。以下是默认值：

```dotenv
CHAT_MODEL=deepseek:deepseek-flash
ANALYSIS_MODEL=deepseek:deepseek-flash
TRANSLATION_MODEL=deepseek:deepseek-flash
ASR_MODEL=bailian:qwen-audio-3.1-asr-flash-filetrans
```

- 问答、分析和翻译支持当前 `pi-ai` 目录中的 DeepSeek、OpenAI 模型。只需提供实际使用的服务商密钥。例如只换问答，设置 `CHAT_MODEL=openai:gpt-4.1-mini` 和 `OPENAI_API_KEY`，分析和翻译仍用 DeepSeek。
- 分析同时负责总结和人物识别，需要图片输入和工具调用；问答需要工具调用；翻译需要 JSON 输出。启动时检查 LLM 型号、分析模型图片输入和所需密钥是否填写，不联网验证账号权限。
- 转写已接入百炼文件转写协议，需 `BAILIAN_API_KEY`。`ASR_MODEL` 优先于旧的 `BAILIAN_MODEL`。只能直接替换为协议兼容的型号，实际可用性由百炼在转写时确认；新协议需要在 `agent/src/ai/asr/` 增加适配器。

修改后重启本地服务；Docker 部署执行 `docker compose up -d --force-recreate app`。启动日志显示各任务的模型。切换只影响新调用，不重写历史消息，也不重新生成已缓存的逐字稿、分析和译文。

## Langfuse 云端观测

同一个 Langfuse 项目可以接收三套环境的记录。开发机在 `~/.config/bili-minutes/dev.env`、服务器在 `.env` 设置同一项目的 `LANGFUSE_BASE_URL`、`LANGFUSE_PUBLIC_KEY` 和 `LANGFUSE_SECRET_KEY`。两把密钥缺任意一把时关闭追踪。修改后重启后端即可，扩展不需要配置密钥。

- 先按 **Environment** 筛选：`npm run dev` → `development`，`npm run test:e2e` → `e2e`，生产 Compose → `production`。普通 `npm test` 不上报。
- 再按 **Tags** 筛选：`chat` 问答、`analysis` 公共分析、`translation` 翻译；实际调用 `inspect_video` 或 `inspect_faces` 时附加 `vision`。直接命中已有总结或译文不会产生新的分析或翻译记录。
- **Release** 默认使用 `agent/package.json` 的版本，可用 `LANGFUSE_RELEASE` 覆盖。旧记录不会自动补标。

环境只用于筛选，不隔离项目成员权限或用量。开启追踪后，会话内容、逐字稿和视频画面可能上传至云端。没有启用追踪的需求时，删除对应环境的观测密钥后重启。

## 持续集成（CI）

向 `main` 发起或更新 PR、推送到 `main` 时，GitHub Actions 会执行两组检查。在 PR 的 **Checks** 页展开失败的步骤即可查看日志。工作流进入默认分支后，也可以在 **Actions → Bili Minutes CI → Run workflow** 手动运行。

- **类型、回归与插件打包**：按锁文件安装依赖，在 Chromium 中加载扩展、模拟后端响应，再构建并校验正式版 ZIP。
- **后端镜像与数据库升级**：在临时 PostgreSQL 17 中还原旧库，验证缺字段时健康检查返回 503、升级后返回 200，重复迁移后消息顺序、账号隔离和原总结不变；最后构建后端镜像。

本地复跑（Node.js 24、Docker，首次运行先执行 `npm run setup`）：

```bash
npm test
npm run release
npm run test:db
docker build --tag bili-minutes:ci ./agent
```

CI 不使用模型密钥，不连接开发库或生产库，也不发布插件或部署服务。如果 Docker 在读取 `node:24-slim` 元数据时超时，先检查镜像源连通性。真实视频、登录与付费模型仍按下节手动验证。

## 回归测试

完成首次配置后在仓库根目录执行。E2E 和人工测试可同时运行；二者使用同一组测试模型密钥，**真实分析会产生费用**。

```bash
npm test                          # 单元测试、类型检查、模拟 UI，无模型调用
npm --prefix agent run test:frames # 真实公开视频独立采帧，无模型调用
npm run test:e2e                  # 真实双账号，请保持 3101 空闲
bash agent/scripts/e2e/run.sh 412 # 模拟后端 412，验证双账号共享转写、私人会话隔离和未核验访问拒绝
node --env-file="$HOME/.config/bili-minutes/dev.env" agent/scripts/e2e/asr.mjs --text # 计费：85 秒样本两档对照
```

脚本启动临时 PostgreSQL 和本地后端，用两个独立 Chromium 配置加载仓库扩展，在原生侧栏注册账号并分析[同一段公开视频](https://www.bilibili.com/video/BV1mRsh6AETT/)。检查阅读位置、总结字数、聊天历史和隔离、播放跳转、并发翻译与缓存复用。依赖 B 站游客可播放该视频，不使用日常浏览器的登录状态。

退出时自动关闭测试浏览器和后端、删除测试数据库。截图和服务日志保存在 `artifacts/e2e/<时间>/`，不纳入 Git。

### 游客音轨验证（可选）

在仓库根目录运行。每轮从 B 站读取三条公开样本，约 45 MB，不登录、不落盘、不调用模型。服务器命令中的 `your-server` 换成已授权的 SSH 别名，远端需要 Node.js 24，无需部署项目。

```bash
node agent/scripts/e2e/audio.mjs --decode  # 本地安装 FFmpeg，核对完整解码时长
ssh your-server 'node --input-type=module' < agent/scripts/e2e/audio.mjs
```

按 `BV:CID` 对比字节数与 SHA256。相同表示两端本次拿到相同内容；服务器默认只校验传输，不执行解码。失败时先区分视频资料、游客播放、音轨下载三个环节，不能单凭一次报错断定需要登录或 IP 受限。建议不同时段复测后，再决定是否改为服务端获取音轨。
