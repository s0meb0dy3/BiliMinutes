# VideoTrace 架构文档

> 一个面向视频（B 站）的多模态理解与问答 Agent 服务。本文档描述目标架构、技术选型、数据模型、关键流程与部署方式。
>
> 定位：**多用户线上服务**，但采用**单机全栈单体**部署，成本低、可逐步长大。
>
> 状态：本文是**目标架构**（MVP-1/MVP-2 要实现的样子）；当前可运行原型见 `agent/`（目前仅 `/chat`、`/reset`，端口 43128）。

---

## 1. 设计目标与约束

- **多用户**：每个用户只能访问自己的会话与数据。
- **可观测**：Agent 全链路（请求 → 模型调用 → 工具调用）可追踪，能看 token/成本/耗时。
- **多用户持久化**：会话、消息落 Postgres，重启不丢；运行观测交给 Langfuse。
- **部署简单**：一台 2C2G 服务器；主机已有 Nginx，其余用 Docker。
- **可演进**：早期单机单体，未来可平滑拆出对象存储、多实例、托管数据库。

---

## 2. 总体架构（分层）

```mermaid
flowchart TB
  subgraph Client["Chrome 扩展（侧栏）"]
    UI["登录/注册 + Chatbox（SSE 流式）"]
  end

  subgraph Edge["主机 Nginx :443"]
    NGX["TLS / 反向代理 / 静态文件"]
  end

  subgraph Service["Node 服务（Fastify + TypeScript）"]
    RT["routes：/auth /chat /conversations"]
    MW["middleware：JWT 校验 → userId"]
    AG["Agent 运行时（pi-agent-core）<br/>tools / ASR / 视频分析"]
    ST["Store（Drizzle）"]
    TRC["Tracer（Langfuse）"]
    RT --> MW --> AG
    AG --> ST
    AG --> TRC
  end

  DB[("Postgres（Docker）")]
  DISK[("主机磁盘 data/")]
  LF["Langfuse Cloud"]

  UI -->|"HTTPS + Bearer JWT"| NGX
  NGX -->|"127.0.0.1:3000"| RT
  ST -->|"SQL"| DB
  AG -.->|"读写文件"| DISK
  TRC -->|"spans"| LF
```

### 一次 /chat 请求时序

```mermaid
sequenceDiagram
  participant C as 扩展
  participant N as Nginx
  participant F as Fastify
  participant A as Agent
  participant P as Postgres
  participant L as Langfuse

  C->>N: POST /chat (Bearer JWT)
  N->>F: 转发到 127.0.0.1:3000
  F->>F: 验 JWT → userId
  F->>P: 读 messages / transcript
  F->>A: prompt() 运行
  A-->>F: 事件流（thinking / text / tool）
  F-->>C: SSE 流式片段
  A->>L: 上报 spans（模型 / 工具 / token / 成本）
  F->>P: 写入 messages
```

---

## 3. 部署架构（单机）

```mermaid
flowchart TB
  User["互联网用户"] --> NGX

  subgraph Host["2C2G 服务器（主机）"]
    NGX["Nginx :80/:443（系统安装）"]
    DATA[("/opt/videotrace/data")]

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
- 文件用 bind mount：app 写 `/app/data`，实际落在主机 `/opt/videotrace/data`，Nginx 的 `/files/` 指向同一目录。

### 端口与网络边界

| 端口 | 谁监听 | 对外 | 说明 |
|---|---|---|---|
| 80/443 | 主机 Nginx | ✅ | 唯一公网入口 |
| 3000 | app 容器（映射到 127.0.0.1） | ❌ | 仅本机 Nginx 转发 |
| 5432 | postgres 容器（不发布） | ❌ | 仅 Docker 内网 |

---

## 4. 技术选型

| 层 | 选型 | 说明 |
|---|---|---|
| 客户端 | Chrome 扩展（原生 HTML/CSS/JS 模块） | 免打包，侧栏 chatbox |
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
- 会话归属用户、指向视频：`conversations`（`user_id`，`video_id` 可空=纯聊天）1—N `messages`；同一视频可多会话，不同用户各自会话互不可见。
- `messages.content` 存**完整消息对象**（JSONB，内含 content 块数组）。
- 文件本体放磁盘，DB 只存路径。
- **观测交给 Langfuse**，不重复落库；需要"用量/成本统计"再加轻量 `runs`。

完整的字段定义、ER 图与设计说明见 **[data-model.md](./data-model.md)**。
