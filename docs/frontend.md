# 前端设计（Frontend Design）

> 侧栏扩展（Chrome MV3）作为客户端，通过 HTTP + SSE 连本地/线上后端。
> 布局：**左侧小栏（会话列表 + 视图入口） + 右侧内容区**。取消原顶部三页签。
> 本文档描述 **MVP-1**：登录 + 会话列表 + 聊天；总结/转写两视图在 MVP-2 填。

---

## 1. 目标与范围

- **一个会话属于某个视频**（`conversations.video_id`；为空 = 纯聊天）。视频分析（逐字稿 + 摘要）**全局共享、各一份**。
- **布局**：左侧小栏负责"选会话 / 新建 / 切换视图 / 退出"；右侧显示内容。
- **总结 / 转写 针对"当前会话关联的那个视频"**（同一视频的多个会话共用同一份逐字稿/摘要）。
- **MVP-1（本期）**：登录门卫 + 左栏会话列表 + 右栏聊天。
- **MVP-2（后续）**：右栏的「总结」「转写」两个视图（视频摘要 / 逐字稿）。

---

## 2. 布局与状态

```
侧栏（登录后）
┌────────────────┬───────────────────────────────┐
│ ＋ 新对话        │  右栏标题（会话名 / 总结 / 转写）  │
├────────────────┤                               │
│ 会话列表         │                               │
│  · 视频A  ✓选中  │        右栏内容区               │
│  · 视频B         │   （聊天 / 总结 / 转写 三选一）   │
│  · 视频C         │                               │
├────────────────┤                               │
│ 总结 │ 转写      │                               │
│ 退出登录         │                               │
└────────────────┴───────────────────────────────┘
```

**状态**：`currentConversationId`（当前会话）+ `currentView`（`chat` | `summary` | `transcript`）。

```mermaid
flowchart TB
  Start([启动]) --> HasToken{"有 token?"}
  HasToken -- 否 --> Login["登录/注册页"]
  HasToken -- 是 --> Me{"GET /auth/me"}
  Me -- "401" --> Login
  Me -- "200" --> Main
  Login -- "成功" --> Main

  subgraph Main["主界面：左栏 + 右栏"]
    direction TB
    Left["左栏"]
    Left -- "点会话" --> Chat["右栏：聊天"]
    Left -- "＋新对话" --> Chat
    Left -- "点「总结」" --> Summary["右栏：总结(当前会话)"]
    Left -- "点「转写」" --> Transcript["右栏：转写(当前会话)"]
    Left -- "退出" --> Login
  end
  Chat -- "401" --> Login
```

要点：
- **未登录只显示登录页**（左栏/右栏都不出现）。
- **点左栏某个会话** → 右栏显示它的聊天（`currentView=chat`，拉历史消息）。
- **点「总结 / 转写」** → 右栏切到 summary / transcript 视图，内容属于 `currentConversationId` 那个视频。
- **没选会话就点总结/转写** → 提示"先选一个会话"。

---

## 3. 接口映射（对应 `docs/api.md`）

| 位置 | 操作 | 接口 |
|---|---|---|
| 登录页 | 登录 / 注册 | `POST /auth/login` / `POST /auth/register` |
| 启动 | 校验 token | `GET /auth/me` |
| 左栏 | 拉会话列表 | `GET /conversations` |
| 左栏 | 新建会话 | `POST /conversations` |
| 右栏·聊天 | 打开会话（含历史） | `GET /conversations/:id` |
| 右栏·聊天 | 发消息（SSE） | `POST /chat` |
| 右栏·总结(MVP-2) | 读摘要 | `GET /videos/:videoId`（`summary`） |
| 右栏·转写(MVP-2) | 读逐字稿 | `GET /videos/:videoId/transcript` |
| 提交视频(MVP-2) | 建/复用视频 | `POST /videos` |

所有业务请求带 `Authorization: Bearer <token>`。

---

## 4. 目录与模块（原生 JS 模块）

```
extension/
├── manifest.json
├── background.js            # service worker（点图标开侧栏）
├── sidepanel.html           # 唯一页面入口
├── styles/
│   ├── tokens.css           # 主题令牌（换配色只改这里）
│   ├── base.css             # 重置 / 基础排版 / 共享小部件
│   ├── auth.css             # 登录/注册视图
│   └── app.css              # 主界面（左栏/右栏/聊天）样式
├── src/
│   ├── main.js              # 入口 + 状态机（登录门卫、currentView、currentConversationId）
│   ├── api.js               # fetch 封装：token、统一 401、SSE 读取
│   ├── lib/
│   │   └── markdown.js      # Markdown 渲染
│   └── views/
│       ├── auth.js          # 登录/注册视图（已实现）
│       ├── conversations.js # 左栏会话列表 + 新建（待做）
│       ├── chat.js          # 右栏聊天（待做）
│       └── reader.js        # 右栏总结/转写（MVP-2）
└── icons/
```

---

## 5. 数据与边界

- **token** 存 `chrome.storage.local`；`api.js` 自动带上。
- **消息不前端存**：进会话时 `GET /conversations/:id` 拉历史渲染。
- **SSE 解析**：`fetch` + `res.body.getReader()`，按 `\n\n` 切帧（复用现有实现）。
- **401 统一处理**：任何请求 401 → 清 token → 回登录页。
- **空态**：无会话提示「点 ＋ 新对话」；未选会话点总结/转写提示「先选会话」。
- **发送中**：禁用输入 + 按钮 loading（复用现有）。
- **渲染**：历史消息 `content` 是完整消息对象，取其 `content` 块（text/thinking/toolCall）显示；thinking 折叠、tool 展开看参数/结果。

---

## 6. 与现有代码的关系

- 现有 `sidepanel.html` 的**顶部三页签将去掉**，改为「左栏 + 右栏」两栏布局。
- 现有 `sidepanel.js` 的**聊天气泡渲染 + SSE 流式**复用到 `chat.js`。
- 后端地址从 `127.0.0.1:43128` 改为可配置（本地 `3100`，线上域名），请求加 `Authorization`。

---

## 7. 实现顺序（切片）

1. **登录/注册页 + token 存储 + 启动校验**（登录门卫）
2. **左栏：会话列表 + 新建会话**（能开会话、看列表、切换）
3. **右栏·聊天**：拉历史渲染 + 发消息 SSE（能聊、能继续历史对话）
4. 收尾：退出登录、401、空态、loading
5. （MVP-2）右栏·总结 / 转写 视图
