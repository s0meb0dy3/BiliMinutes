# API 契约（API Contract）

> 前后端接口约定。**代码按本文件实现**；改接口先改这里。
> 基址：本地 `http://127.0.0.1:3000`（本机 Docker 占用 3000 时用 3100），线上 `https://<域名>`。

---

## 1. 通用约定

- **格式**：JSON（`Content-Type: application/json`），文件上传/下载除外。
- **鉴权**：除 `POST /auth/register`、`POST /auth/login`、`GET /health` 外，都要带：
  ```
  Authorization: Bearer <JWT>
  ```
- **时间**：ISO 8601；**ID**：uuid。
- **错误格式**：
  ```json
  { "error": { "code": "email_exists", "message": "邮箱已注册" } }
  ```
- **状态码**：400 参数错 / 401 未登录 / 403 无权限 / 404 不存在 / 409 冲突 / 500 服务端错。

---

## 2. 健康检查

### GET /health → `200 { "ok": true }`

---

## 3. 鉴权

### POST /auth/register
- 请求 `{ email, password(≥8) }` → `201 { token, user:{id,email} }`
- 错误：400 格式；409 邮箱已存在

### POST /auth/login
- 请求 `{ email, password }` → `200 { token, user:{id,email} }`
- 错误：401 邮箱或密码错误

### GET /auth/me
- 鉴权：需要 → `200 { user:{id,email} }`（扩展启动校验 token）

> JWT：HS256，payload `{ sub: userId, email }`，7 天有效；`JWT_SECRET` 来自 `.env`。

---

## 4. 视频（videos，全局唯一、可共享）

> 一个视频的分析：ASR 逐字稿 + 摘要，只做一次，多用户/多会话复用。

### POST /videos（提交视频，创建或复用）
- 鉴权：需要
- 请求：
  ```json
  { "sourceUrl": "https://www.bilibili.com/video/BV...", "sourceKey": "可选，如 BV1xx:cid123" }
  ```
- 行为：按 `source_key` 查已有则**复用**；否则新建并开始 ASR（状态 processing）。
- 响应 `201`：
  ```json
  { "video": { "id": "uuid", "sourceKey": "...", "title": "...", "status": "processing|ready" } }
  ```

### GET /videos/:id（状态 + 摘要）
- 鉴权：需要
- 响应 `200`：
  ```json
  { "video": { "id": "uuid", "title": "...", "status": "ready", "summary": "视频摘要……" } }
  ```
- 进度：前端轮询本接口看 `status`（processing → ready/failed）。

### GET /videos/:id/transcript（逐字稿）
- 鉴权：需要
- 响应 `200`：
  ```json
  { "transcript": { "cues": [ { "id": "...", "speakerId": "0", "startMs": 0, "endMs": 1000, "text": "..." } ], "fullText": "...", "language": "zh" } }
  ```

---

## 5. 会话（conversations，归属用户、指向视频）

### POST /conversations（新建对话）
- 鉴权：需要
- 请求：
  ```json
  { "videoId": "可选 uuid（关联某视频）；不传 = 纯聊天", "title": "可选" }
  ```
- 响应 `201`：
  ```json
  { "conversation": { "id": "uuid", "videoId": "uuid|null", "title": "...", "createdAt": "..." } }
  ```

### GET /conversations（当前用户的对话列表）
- 鉴权：需要
- 响应 `200`：
  ```json
  { "conversations": [ { "id": "uuid", "videoId": "uuid|null", "title": "...", "updatedAt": "..." } ] }
  ```
- 说明：只返回当前 `userId` 的对话；`videoId` 供前端取视频摘要/逐字稿。

### GET /conversations/:id（对话详情 + 历史消息）
- 鉴权：需要
- 响应 `200`：
  ```json
  {
    "conversation": { "id": "uuid", "videoId": "uuid|null", "title": "..." },
    "messages": [ { "id": "uuid", "role": "user", "content": [ ... ], "createdAt": "..." } ]
  }
  ```
- 说明：
  - `messages` 即历史，前端据此渲染；**继续对话** = 直接 `POST /chat {conversationId, text}`。
  - 摘要/逐字稿属于**视频**：若 `videoId` 非空，前端用 `GET /videos/:videoId` 取 `summary`、`GET /videos/:videoId/transcript` 取逐字稿。
- 错误：404 不存在或不属于当前用户。

---

## 6. 聊天（SSE 流式）

### POST /chat
- 鉴权：需要
- 请求：
  ```json
  { "conversationId": "uuid", "text": "用户这一轮说的话" }
  ```
- 响应：`text/event-stream`（SSE）。帧格式 `data: <json>\n\n`。
- 服务端：验 token → 校验会话归属 → 读历史 → 跑 Agent → 边跑边推 → 结束落库。
- 事件：

| `type` | 字段 | 含义 |
|---|---|---|
| `thinking` | `text` | 思考增量 |
| `text` | `text` | 正文增量 |
| `tool` | `toolCallId, toolName, args` | 开始调用工具 |
| `tool_end` | `toolCallId, toolName, isError, durationMs, result` | 工具结束 |
| `done` | — | 本轮结束 |
| `error` | `message` | 出错 |

- 前端注意：POST 不能用 `EventSource`，用 `fetch` 读流（`res.body.getReader()`）。

---

## 7. 文件（私有，按视频鉴权）

- 文件默认**私有**，不对外直发；App 写 `data/files/`，DB `files` 存路径。

### GET /videos/:id/files/:fileId
- 鉴权：**需要**（登录用户）
- 校验：`file → 所属 video`（视频分析共享，登录即可读该视频产物）。
- 响应：文件二进制。
- 实现：App 校验后 `stream`；或校验后用 Nginx `X-Accel-Redirect` 内部转发。
- MVP-1 暂无文件，此接口 MVP-2 启用。

---

## 8. curl 示例

```bash
# 注册
curl -X POST http://127.0.0.1:3100/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"a@b.com","password":"12345678"}'

# 提交视频（MVP-2）
curl -X POST http://127.0.0.1:3100/videos -H 'Content-Type: application/json' \
  -H "Authorization: Bearer <JWT>" -d '{"sourceUrl":"https://www.bilibili.com/video/BV..."}'

# 新建对话（纯聊天可省略 videoId）
curl -X POST http://127.0.0.1:3100/conversations -H 'Content-Type: application/json' \
  -H "Authorization: Bearer <JWT>" -d '{"title":"随便聊"}'

# 聊天（SSE）
curl -N -X POST http://127.0.0.1:3100/chat -H 'Content-Type: application/json' \
  -H "Authorization: Bearer <JWT>" -d '{"conversationId":"<uuid>","text":"你好"}'
```
