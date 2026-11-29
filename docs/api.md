# API 契约（API Contract）

> 前后端接口约定。**代码按本文件实现**；改接口先改这里。
> 基址：本地 `http://127.0.0.1:3000`，线上 `https://<域名>`。

---

## 1. 通用约定

- **格式**：请求/响应均为 JSON（`Content-Type: application/json`），文件上传除外。
- **鉴权**：除 `POST /auth/register`、`POST /auth/login`、`GET /health` 外，所有接口都要带：
  ```
  Authorization: Bearer <JWT>
  ```
- **时间**：ISO 8601 字符串（如 `2026-11-29T11:00:00.000Z`）。
- **ID**：uuid 字符串。
- **错误格式**：HTTP 状态码 + JSON：
  ```json
  { "error": { "code": "email_exists", "message": "邮箱已注册" } }
  ```
- **常见状态码**：`400` 参数错误，`401` 未登录/token 无效，`403` 无权限，`404` 不存在，`409` 冲突，`500` 服务端错误。

---

## 2. 健康检查

### GET /health
- 鉴权：无
- 响应 `200`：`{ "ok": true }`

---

## 3. 鉴权

### POST /auth/register（注册）
- 鉴权：无
- 请求：
  ```json
  { "email": "a@b.com", "password": "至少8位" }
  ```
- 响应 `201`：
  ```json
  { "token": "<JWT>", "user": { "id": "uuid", "email": "a@b.com" } }
  ```
- 错误：`400` 格式不合法；`409` 邮箱已存在

### POST /auth/login（登录）
- 鉴权：无
- 请求：
  ```json
  { "email": "a@b.com", "password": "..." }
  ```
- 响应 `200`：
  ```json
  { "token": "<JWT>", "user": { "id": "uuid", "email": "a@b.com" } }
  ```
- 错误：`401` 邮箱或密码错误

### GET /auth/me（校验 token / 取当前用户）
- 鉴权：需要
- 响应 `200`：`{ "user": { "id": "uuid", "email": "a@b.com" } }`
- 用途：扩展启动时校验本地 token 是否还有效

> **JWT**：`HS256`，payload 至少含 `{ sub: userId, email }`，有效期 7 天。`JWT_SECRET` 来自 `.env`。

---

## 4. 会话（conversations）

### POST /conversations（新建会话）
- 鉴权：需要
- 请求：
  ```json
  { "title": "可选", "sourceUrl": "可选，B站视频链接" }
  ```
- 响应 `201`：
  ```json
  { "conversation": { "id": "uuid", "title": "...", "sourceUrl": "...", "createdAt": "..." } }
  ```

### GET /conversations（当前用户的会话列表）
- 鉴权：需要
- 响应 `200`：
  ```json
  { "conversations": [ { "id": "uuid", "title": "...", "updatedAt": "..." } ] }
  ```
- 说明：只返回当前 `userId` 的会话。

### GET /conversations/:id（会话详情 + 历史消息）
- 鉴权：需要
- 响应 `200`：
  ```json
  {
    "conversation": {
      "id": "uuid", "title": "...", "sourceUrl": "...",
      "status": "ready",
      "summary": "视频摘要……"
    },
    "messages": [
      { "id": "uuid", "role": "user", "content": [ { "type": "text", "text": "..." } ], "createdAt": "..." }
    ]
  }
  ```
  - `status`：转写/分析状态 `none | processing | ready | failed`；`summary`：中文摘要（未完成时为空）。
- 说明：
  - `messages` 就是这段会话的**历史**，前端据此渲染聊天记录。
  - **继续对话**：拿到 `conversation.id` 后，直接 `POST /chat { conversationId, text }` 即可接着聊（服务端从库里重建上下文）。
- 错误：`404` 会话不存在或不属于当前用户

---

## 5. 聊天（SSE 流式）

### POST /chat
- 鉴权：需要
- 请求：
  ```json
  { "conversationId": "uuid", "text": "用户这一轮说的话" }
  ```
- 响应：`Content-Type: text/event-stream`（SSE 流）
- 说明：
  - 服务端先做：验 token → 校验会话归属 → 读历史消息 → 跑 Agent → 边跑边推事件 → 结束后落库。
  - **SSE 帧格式**：`data: <json>\n\n`（两个换行分界）。
- **事件类型**（每条 `data` 都是一个 JSON）：

| `type` | 字段 | 含义 |
|---|---|---|
| `thinking` | `text` | 思考增量 |
| `text` | `text` | 正文增量 |
| `tool` | `toolCallId, toolName, args` | 开始调用工具 |
| `tool_end` | `toolCallId, toolName, isError, durationMs, result` | 工具结束 |
| `done` | — | 本轮结束 |
| `error` | `message` | 出错 |

- 示例流：
  ```
  data: {"type":"thinking","text":"用户在问天气…"}

  data: {"type":"tool","toolCallId":"t1","toolName":"web_search","args":{"query":"北京天气"}}

  data: {"type":"tool_end","toolCallId":"t1","toolName":"web_search","isError":false,"durationMs":1200,"result":"…"}

  data: {"type":"text","text":"北京今天"}

  data: {"type":"text","text":"晴…"}

  data: {"type":"done"}

  ```
- 前端注意：因为是 **POST**，不能用 `EventSource`，要用 `fetch` 读响应流（`res.body.getReader()`）解析 `data:`。

---

## 6. 视频 / 转写（MVP-2，先占位）

> 以下接口 MVP-2 再细化，先约定形态。

### POST /conversations/:id/transcribe
- 鉴权：需要
- 请求：`audio/mp4` 二进制（或 `{ "sourceUrl": "..." }`，取决于取音频方式）
- 响应 `202`：`{ "status": "processing" }`
- 进度/结果：前端轮询 `GET /conversations/:id`，看 `conversation.status`（processing → ready/failed）；完成后从同一响应的 `summary` 和 `GET /conversations/:id/transcript` 取摘要与逐字稿。

### GET /conversations/:id/transcript
- 鉴权：需要
- 响应 `200`：
  ```json
  { "transcript": { "cues": [ { "id": "...", "speakerId": "0", "startMs": 0, "endMs": 1000, "text": "..." } ], "fullText": "...", "language": "zh" } }
  ```

---

## 7. 文件（私有，按会话鉴权）

- **文件默认私有**：不对外公开直发（不暴露 `data/files` 目录）。
- App 写文件到 `data/files/`，DB `files` 表存相对路径。

### GET /conversations/:id/files/:fileId（下载 / 查看文件）
- 鉴权：**需要**
- 校验：`file → 所属 conversation → user_id == 当前用户`，否则 `403`。
- 响应：文件二进制（`Content-Type` 按类型）。
- 实现：App 校验归属后 `stream` 文件；或用 Nginx `X-Accel-Redirect` 内部转发（性能更好、不公开目录）。
- MVP-1 暂无用户文件，此接口 MVP-2 启用。

---

## 8. 鉴权与错误示例（curl）

```bash
# 注册
curl -X POST http://127.0.0.1:3000/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"a@b.com","password":"12345678"}'
# → {"token":"...","user":{"id":"...","email":"a@b.com"}}

# 用 token 调 chat（SSE）
curl -N -X POST http://127.0.0.1:3000/chat \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <JWT>' \
  -d '{"conversationId":"<uuid>","text":"你好"}'
```
