# Bili Minutes 架构文档

**同一个 B 站公开视频，大家看同一份逐字稿和默认总结，但各聊各的。** 视频资料由系统生成；用户可以触发生成，不能通过聊天改写公共结果。

当前实现内部仍把共享分析和私人问答拆成两条链路，但用户侧只有一个入口：草稿页的 `Minutes it!`。已有默认总结的视频直接复用旧结果，不批量重新分析。

---

## 1. 设计目标与约束

- **共享范围**：只有确认可公开共享的视频才复用资料。扩展能借某个用户的登录态取到音频，不等于该音频可以共享给所有人。
- **私人会话**：每个用户只能访问自己的会话。个人提问、聊天历史和定制总结都不作为公共资料的生成输入。
- **可观测**：Agent 全链路（请求 → 模型调用 → 工具调用）可追踪，能看 token/成本/耗时。
- **多用户持久化**：会话、消息落 Postgres，重启不丢；运行观测交给 Langfuse。
- **部署简单**：一台 2C2G 服务器；主机已有 Nginx，其余用 Docker。
- **可演进**：早期单机单体，未来可平滑拆出对象存储、多实例、托管数据库。

---

## 2. 两条业务路径，一个后端

```mermaid
flowchart TD
  Start["草稿页点击「Minutes it!」"] --> ASR["创建视频会话 → 扩展取音频 → 后端转写"]
  ASR -->|保存| Text[("共享逐字稿")]
  Text -->|① 立即展示| View["侧栏：转写 / 总结"]
  Text --> Analyze["后台分析 Agent：读稿、选帧取头像、写总结"]
  Analyze -->|完成后统一提交| Result[("共享结果：总结、说话人标签、头像")]
  Result -->|② 自动更新| View
  Text -->|只读| Chat["普通对话 Agent"]
  Ask["侧栏：用户提问"] --> Chat
  Chat -->|回答只存入| History[("该用户的会话")]
```

### 路径一：处理视频，生成共享资料

草稿页只有当前视频和一个 `Minutes it!` 入口。点击时先为该视频创建/复用会话，再调用 `POST /videos/:id/analyze`；该 SSE 连接只传媒体请求和结束状态。`GET /videos/:id` 的 `hasTranscript` 表示可读，`analysisStatus` 表示 `idle / running / ready / failed`。

1. **先展示逐字稿。** 扩展从视频页取音频，后端调用百炼转写并保存带时间戳和说话人编号的逐字稿。转写页立即显示正文，先用「说话人 1 / 2」和默认头像；此时已可提问，不必等总结。
2. **后台分析，完成后再发布。** 分析 Agent 按固定任务阅读逐字稿、生成默认总结、推断说话人标签。需要头像时，它选择时间段，由扩展在视频页截帧、裁剪并回传候选头像。候选结果不对用户展示；分析结束后，后端一次发布总结、标签和选定头像。无法确认的说话人保留默认信息，不影响阅读。
3. **前台自动更新。** 首版可让侧栏在分析期间轮询视频状态：有逐字稿就显示，分析结果提交后自动刷新总结和转写页并停止轮询。用户只看到「总结」「转写」「对话」；分析 Agent 的推理、工具调用和采帧指令不作为界面内容，也不写入私人聊天记录。

两步都按视频复用：已有逐字稿就跳过转写，已有完整分析就直接展示；多人同时点击也只运行一份。后台分析运行在同一个 Fastify 服务内，不需要为它另起服务。

### 路径二：和视频对话，只写私人消息

`POST /chat` 先校验会话属于当前用户，再读取本人的历史。回答视频内容问题时，如果还没有逐字稿，就调用路径一的转写步骤；不必等默认总结生成。聊天 Agent 读取资料后流式回答，后端只把本轮消息写入当前会话，不给聊天 Agent 注册修改公共摘要、标签或头像的工具。

例如，小明说「把总结缩成一句话」，这句话应出现在小明的聊天记录中；小红再打开总结页，看到的仍是同一份默认总结。

---

## 3. 目标部署架构（单机）

```mermaid
flowchart TB
  User["互联网用户"] --> NGX

  subgraph Host["2C2G 服务器（主机）"]
    NGX["Nginx :80/:443（系统安装）"]
    DATA[("/srv/bili-minutes/data")]

    subgraph Docker["Docker Compose"]
      APP["app 容器<br/>Fastify :3000"]
      PG[("postgres 容器<br/>volume: pgdata")]
      APP --> PG
    end

    NGX -->|"反代 127.0.0.1:3000"| APP
    NGX -->|"/files 直发"| DATA
    APP -.->|"bind mount ./data"| DATA
  end
```

- **Nginx 在主机**（复用已有），**不进 Docker**；避免与容器争抢 80/443。
- **app + postgres 在 Docker**：一条 `docker compose up -d` 启动。
- `app` 只发布到 `127.0.0.1:3000`，公网只经 Nginx。
- `postgres` 不发布端口，仅 Docker 内网可访问（app 用服务名 `postgres` 连接）。
- 文件用 bind mount：app 写 `/app/data`，实际落在主机 `/srv/bili-minutes/data`，Nginx 的 `/files/` 指向同一目录。

### 端口与网络边界

| 端口 | 谁监听 | 对外 | 说明 |
|---|---|---|---|
| 80/443 | 主机 Nginx | ✅ | 唯一公网入口 |
| 3000 | app 容器（映射到 127.0.0.1） | ❌ | 仅本机 Nginx 转发 |
| 5432 | postgres 容器（不发布） | ❌ | 仅 Docker 内网 |

---

## 4. 技术选型

**查看 Agent 轨迹**：按 [Langfuse 云端观测](development.md#langfuse-云端观测) 配置。先筛选 `development`、`e2e` 或 `production`，普通问答查 `chat.turn`，同一会话按 Session 聚合；后台分析查 `video.analyze`，翻译查 `video.translate`，按 metadata 的 `videoId` 筛选。已有摘要直接复用，不产生分析 trace。

每次模型调用和每次工具执行单独记录。排查头像时，先看 `inspect_faces` 的候选帧，再看 `update_speaker` 的候选编号，最后看 `publish` 的已发布头像。开启后，新请求使用的输入（包括历史上下文）、模型输出和图片会原样发送到所配置的项目；不回填历史、不上传原始音频。未配置密钥时不启用追踪。

| 层 | 选型 | 说明 |
|---|---|---|
| 客户端 | Chrome MV3 扩展（Vue 3、TypeScript、Tailwind CSS） | Vite 构建到 `dist/extension`，原生侧栏运行 |
| 网关 | **主机 Nginx** | TLS、SSE 反代、静态文件 |
| Web 框架 | **Fastify** + **zod** | 高性能、schema 校验；自带 pino 日志 |
| 鉴权 | **jose（JWT）** + **argon2** | 密码哈希、签发/校验 token |
| Agent | **pi-agent-core** | 有状态 Agent、工具循环、事件流 |
| ORM | **Drizzle ORM** + `pg` | 类型安全、贴近 SQL、迁移清晰 |
| 数据库 | **Postgres**（Docker） | 结构化持久化 |
| 文件存储 | 主机磁盘（bind mount） | DB 只存路径 |
| 观测 | **pino** + **Sentry** + **Langfuse Cloud** | 日志 / 错误 / 链路追踪 |
| 部署 | Docker Compose（app + postgres） | 主机 Nginx 作网关 |

---

## 5. 数据模型

核心表（MVP）：`users` / `videos` / `transcripts` / `conversations` / `messages` / `files`。

- 视频分析全局共享：`videos`（按 `source_key` 唯一）1—1 `transcripts`、自带 `summary`；`videos` 1—N `files`。
- 会话归属用户、指向视频：`conversations`（`user_id`，`video_id`）1—N `messages`；同一用户对同一视频只有一个会话，不同用户各自会话互不可见。
- `messages.content` 存**完整消息对象**（JSONB，内含 content 块数组）。
- 文件本体放磁盘，DB 只存路径。
- **观测交给 Langfuse**，不重复落库；需要"用量/成本统计"再加轻量 `runs`。

完整的字段定义、ER 图与设计说明见 **[data-model.md](./data-model.md)**。
