# 数据模型（Data Model）

> 本文档是"给人看"的概览：ER 图 + 数据字典 + 设计说明。
> 状态：本文描述 **MVP 目标数据模型**；`agent/src/db/schema.ts`（Drizzle）为唯一真相，本文档随之更新、不单独手改。

---

## 1. 关系总览（ER 图）

```mermaid
erDiagram
    users ||--o{ conversations : 拥有
    videos ||--|| transcripts : "1视频1逐字稿"
    videos ||--o{ conversations : "1视频多对话"
    videos ||--o{ files : "分析产物"
    conversations ||--o{ messages : 包含

    users {
        uuid id PK
        text email UK
        text password_hash
        timestamptz created_at
    }
    videos {
        uuid id PK
        text source_key UK
        text source_url
        text title
        text status
        text summary
        timestamptz created_at
    }
    transcripts {
        uuid id PK
        uuid video_id FK
        jsonb cues
        text full_text
        text language
        int duration_ms
        timestamptz created_at
    }
    conversations {
        uuid id PK
        uuid user_id FK
        uuid video_id FK
        text title
        timestamptz created_at
        timestamptz updated_at
    }
    messages {
        uuid id PK
        uuid conversation_id FK
        text role
        jsonb content
        timestamptz created_at
    }
    files {
        uuid id PK
        uuid video_id FK
        text kind
        text path
        bigint size
        timestamptz created_at
    }
```

- `||--o{` 一对多；`||--||` 一对一。
- **视频分析（videos + transcripts + summary）全局唯一、共享**；**会话（conversations）归属用户、可多对一指向视频**；**消息（messages）按会话、用户私有**。

> **观测数据（runs / tool_calls）先不进数据库**，交给 Langfuse（见第 4 节）。需要产品级"用量/成本统计"时再加。

---

## 2. 核心表

### users（用户）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK, default gen_random_uuid() | 用户唯一 id |
| `email` | text | unique, not null | 登录账号 |
| `password_hash` | text | not null | 密码**哈希**（bcrypt），不存明文 |
| `created_at` | timestamptz | not null, default now() | 注册时间 |

### videos（视频分析，全局唯一、共享）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | |
| `source_key` | text | **unique**, not null | 视频唯一标识（如 `bvid:cid` 或规范化 URL），用于去重 |
| `source_url` | text | | 原始链接 |
| `title` | text | | 标题 |
| `status` | text | | none / processing / ready / failed |
| `summary` | text | | 中文摘要（**视频级，一份**，共享） |
| `created_at` | timestamptz | not null, default now() | |

### transcripts（逐字稿，1 视频 1 份）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | |
| `video_id` | uuid | FK → videos.id, **unique**, not null | 1 视频 ↔ 1 逐字稿 |
| `cues` | jsonb | not null | 结构化句子：`[{id,speakerId,startMs,endMs,text}]` |
| `full_text` | text | | 拼接纯文本（便于搜索） |
| `language` | text | | 语言 |
| `duration_ms` | int | | 视频时长 |
| `created_at` | timestamptz | not null, default now() | |

### conversations（对话线程，归属用户，指向视频）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | |
| `user_id` | uuid | FK → users.id, not null | 属于哪个用户（隔离） |
| `video_id` | uuid | FK → videos.id | 关联视频；新会话必填，历史纯聊天记录保留但不再展示 |
| `title` | text | | 标题（如视频标题） |
| `created_at` | timestamptz | not null, default now() | |
| `updated_at` | timestamptz | not null, default now() | |

> 同一用户对同一视频只有**一个** conversation；不同用户可各自对同一视频开 conversation（共享同一份 video/transcript/summary，但对话互不可见）。历史重复数据保留，列表中只展示最近一条。

### messages（消息 = 对话里的一条）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | |
| `conversation_id` | uuid | FK → conversations.id, not null | 属于哪个对话 |
| `role` | text | not null | `user` / `assistant` / `toolResult` |
| `content` | jsonb | not null | **完整消息对象**（见下） |
| `created_at` | timestamptz | not null, default now() | |

`content` 列存的是**整条完整消息对象**（恢复上下文时直接读回即可）。消息对象里的 `content` 字段才是内容块数组（text/thinking/toolCall）。工具调用与结果靠 `id` / `toolCallId` 配对：

```jsonc
// user
{ "role": "user", "content": [ { "type": "text", "text": "我叫小明" } ], "timestamp": 1735934253000 }

// assistant（带 model/usage/stopReason 等元数据）
{ "role": "assistant",
  "content": [ { "type": "thinking", "thinking": "..." },
               { "type": "text", "text": "你好，小明！" } ],
  "api": "openai-completions", "provider": "deepseek", "model": "deepseek-flash",
  "usage": { }, "stopReason": "stop", "timestamp": 1735934254000 }

// toolResult（用 toolCallId 关联对应 toolCall）
{ "role": "toolResult", "toolCallId": "call_1", "toolName": "web_search",
  "content": [ { "type": "text", "text": "搜索结果……" } ], "isError": false, "timestamp": 1735934255000 }
```

### files（视频的分析产物，本体在磁盘）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | |
| `video_id` | uuid | FK → videos.id, not null | 属于哪个视频 |
| `kind` | text | | audio / screenshot / avatar / export |
| `path` | text | not null | **相对 data/ 的路径**（本体在磁盘） |
| `size` | bigint | | 字节 |
| `created_at` | timestamptz | not null, default now() | |

---

## 3. 可选表（按需再加，不进 MVP）

### runs（每次 agent 运行一条）

> **何时需要**：要做"每个对话花了多少 token/钱""用量统计/账单"这类产品功能时才加；只是调试的话 Langfuse 已够。

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | uuid PK | |
| `conversation_id` | uuid FK → conversations.id | |
| `status` | text | running / completed / failed / cancelled |
| `started_at` / `ended_at` | timestamptz | |
| `total_tokens` | int | token 合计 |
| `total_cost` | numeric | 成本 |
| `trace_id` | text | 关联 Langfuse trace |

### tool_calls（每次工具调用一条）

> **何时需要**：只有要在界面展示"工具调用历史"时才加；否则 Langfuse 已记录，无需建表。

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | uuid PK | |
| `run_id` | uuid FK → runs.id | |
| `tool_name` | text | 如 web_search |
| `args` | jsonb | 参数 |
| `result_summary` | text | 结果摘要 |
| `duration_ms` | int | 耗时 |
| `is_error` | boolean | 是否失败 |
| `created_at` | timestamptz | |

---

## 4. 为什么观测数据放 Langfuse、而不放业务库

| | Langfuse | 业务 Postgres |
|---|---|---|
| 定位 | 观测/调试后端（看 trace、排查） | 产品数据源（支撑功能/界面/统计） |
| 数据 | 详细 span、prompt/响应、token/成本/耗时 | 用户、视频、会话、消息等业务数据 |
| 归属 | 第三方（有保留期/额度） | 自己可控、可查、可迁移 |

**原则**：产品功能要用、要查的数据放自己库；纯调试/追踪放 Langfuse。需要"成本/用量"产品功能时，再加轻量 `runs`。

---

## 5. 索引

```
videos(source_key)             -- unique，去重
conversations(user_id,video_id) -- unique，同一用户每个视频一个会话
conversations(video_id)        -- 列某视频下的会话
messages(conversation_id)      -- 读某会话的消息
transcripts(video_id)          -- unique，一对一
files(video_id)
```

---

## 6. 关键设计说明

1. **视频分析全局共享（videos 唯一）**：按 `source_key` 去重，ASR/摘要只做一次，多用户、多会话复用——省成本省时间。
2. **transcripts / summary 各一份，挂 video**：它们是"视频的内容"和"对视频的总结"，与"聊了几次"无关。
3. **conversation 归属用户、指向 video**：同一用户对同一视频只有一个会话；不同用户各自会话互不可见。历史 `video_id` 为空的数据不再进入会话列表。
4. **`content` 存完整消息对象（JSONB）**：整存整取，恢复上下文时直接读回，`toolCall`/`toolResult` 天然配对。
5. **文件本体入磁盘，DB 只存路径**。
6. **观测交给 Langfuse**：详细链路不进业务库；需要成本/用量统计再加轻量 `runs`。
7. **密码只存哈希**（bcrypt）。
8. **工具调用配对**：`toolCall.id` 与 `toolResult.toolCallId` 一致。
