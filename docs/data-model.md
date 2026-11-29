# 数据模型（Data Model）

> 本文档是"给人看"的概览：ER 图 + 数据字典 + 设计说明。
> 状态：本文描述 **MVP 目标数据模型**；`agent/src/db/schema.ts`（Drizzle）将在 MVP-1 落地并作为唯一真相，本文档随之更新、不单独手改。

---

## 1. 关系总览（ER 图）

```mermaid
erDiagram
    users ||--o{ conversations : 拥有
    conversations ||--o{ messages : 包含
    conversations ||--|| transcripts : 对应
    conversations ||--o{ files : 关联

    users {
        uuid id PK
        text email UK
        text password_hash
        timestamptz created_at
    }
    conversations {
        uuid id PK
        uuid user_id FK
        text title
        text source_url
        text status
        text summary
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
    transcripts {
        uuid id PK
        uuid conversation_id FK
        jsonb cues
        text full_text
        text language
        int duration_ms
        timestamptz created_at
    }
    files {
        uuid id PK
        uuid conversation_id FK
        text kind
        text path
        bigint size
        timestamptz created_at
    }
```

- `||--o{` = 一对多；`||--||` = 一对一。
- 所有"子表"都通过外键（`user_id` / `conversation_id`）挂到父表。

> **观测数据（runs / tool_calls）先不进数据库**，交给 Langfuse（详见第 4 节）。需要产品级"用量/成本统计"时再加。

---

## 2. 核心表（MVP 就用这 5 张）

### users（用户）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK, default gen_random_uuid() | 用户唯一 id |
| `email` | text | unique, not null | 登录账号 |
| `password_hash` | text | not null | 密码**哈希**（argon2），不存明文 |
| `created_at` | timestamptz | not null, default now() | 注册时间 |

### conversations（会话 = 一次视频分析对话）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | 会话 id |
| `user_id` | uuid | FK → users.id, not null | 属于哪个用户（多用户隔离） |
| `title` | text | | 标题（如视频标题） |
| `source_url` | text | | 视频链接（B 站 URL） |
| `status` | text | | 转写/分析状态：none / processing / ready / failed |
| `summary` | text | | 中文摘要（「总结」页展示） |
| `created_at` | timestamptz | not null, default now() | |
| `updated_at` | timestamptz | not null, default now() | |

### messages（消息 = 对话里的一条）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | 消息 id |
| `conversation_id` | uuid | FK → conversations.id, not null | 属于哪个会话 |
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

> 好处：恢复对话时 `rows.map(r => r.content)` 直接就是 `agent.state.messages`，不用手工补字段，工具调用也天然配对。

### transcripts（逐字稿 = ASR 转写结果，一个会话一份）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | |
| `conversation_id` | uuid | FK → conversations.id, **unique**, not null | 1 会话 ↔ 1 逐字稿 |
| `cues` | jsonb | not null | 结构化句子：`[{id,speakerId,startMs,endMs,text}]` |
| `full_text` | text | | 拼接的纯文本（可选，便于全文搜索） |
| `language` | text | | 语言 |
| `duration_ms` | int | | 视频时长 |
| `created_at` | timestamptz | not null, default now() | |

### files（文件元数据，本体在磁盘）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid | PK | |
| `conversation_id` | uuid | FK → conversations.id | 属于哪个会话 |
| `kind` | text | | audio / screenshot / avatar / export |
| `path` | text | not null | **相对 data/ 的路径**（本体在磁盘） |
| `size` | bigint | | 字节 |
| `created_at` | timestamptz | not null, default now() | |

---

## 3. 可选表（按需再加，不进 MVP）

### runs（每次 agent 运行一条）

> **何时需要**：要做"每个会话花了多少 token/钱""用量统计/账单""历史运行列表"这类**产品功能**时才加；只是调试的话，Langfuse 已经够。

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | uuid PK | |
| `conversation_id` | uuid FK → conversations.id | |
| `status` | text | running / completed / failed / cancelled |
| `started_at` / `ended_at` | timestamptz | |
| `total_tokens` | int | 本次运行 token 合计 |
| `total_cost` | numeric | 本次运行成本 |
| `trace_id` | text | 关联 Langfuse trace |

### tool_calls（每次工具调用一条）

> **何时需要**：只有要在界面里**展示"工具调用历史"**时才加；否则 **Langfuse 已记录，永远不用建**。

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | uuid PK | |
| `run_id` | uuid FK → runs.id | |
| `tool_name` | text | 如 web_search / get_weather |
| `args` | jsonb | 调用参数 |
| `result_summary` | text | 结果摘要（大结果截断） |
| `duration_ms` | int | 耗时 |
| `is_error` | boolean | 是否失败 |
| `created_at` | timestamptz | |

---

## 4. 为什么观测数据放 Langfuse、而不放业务库

| | Langfuse | 业务 Postgres |
|---|---|---|
| 定位 | 观测/调试后端（看 trace、排查） | 产品数据源（支撑功能/界面/统计） |
| 数据 | 详细 span、prompt/响应、token/成本/耗时 | 用户、会话、消息、需要查询的业务数据 |
| 归属 | 第三方（有保留期/额度） | 自己可控、可查、可迁移 |

**原则**：产品功能要用、要查的数据放自己库；纯调试/追踪放 Langfuse。需要"成本/用量"产品功能时，再加一张轻量 `runs`（汇总 + trace_id），明细仍在 Langfuse。

---

## 5. 索引（常用查询字段）

```
conversations(user_id)            -- 列某用户的会话
messages(conversation_id)         -- 读某会话的消息（按 created_at 排序）
transcripts(conversation_id)      -- unique，一对一
files(conversation_id)
```

---

## 6. 关键设计说明

1. **密码只存哈希**（argon2）：防拖库/备份泄露导致用户密码外泄。
2. **`content` 存完整消息对象（JSONB）**：一条消息含多种内容块、且有 role/usage/toolCallId 等元数据；整存整取，恢复上下文时直接读回，不用手工拼。
3. **conversation 与 message 分表**：一个会话多条消息，一对多，避免重复。
4. **transcript 单独成表（1:1）**：逐字稿是"素材"不是"聊天消息"；单独存便于展示、问答复用、避免重复 ASR。
5. **文件本体入磁盘，DB 只存路径**：避免大二进制撑爆数据库。
6. **观测交给 Langfuse**：详细链路不进业务库，避免重复；需要成本/用量统计再加轻量 `runs`。
7. **所有子表带外键**：既表达归属，又用于按 `user_id` / `conversation_id` 查询与隔离。
8. **工具调用配对**：`toolCall.id` 与 `toolResult.toolCallId` 必须一致；还原历史时依此把"调用"和"结果"对上（同一轮多次调用也不会错乱）。
