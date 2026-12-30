# Bili Minutes 架构

[首页](../README.md) · [开发与测试](development.md) · [部署](../deploy/README.md)

用户打开一段视频后，可以先读逐字稿，等总结完成后再按章节回看。分析 Agent 整理同一分 P 可复用的资料，问答 Agent 只为当前用户查找证据和生成回答。

## 从点击到阅读

```mermaid
sequenceDiagram
    participant UI as Chrome 侧栏
    participant API as Fastify
    participant DB as PostgreSQL
    participant ASR as 百炼
    participant Agent as 分析 Agent
    UI->>API: Minutes it! 提交 BV:CID
    API->>DB: 核验后创建或复用视频和会话
    UI->>API: 请求分析
    opt 缺少逐字稿
        opt 没有可复用的音频
            API-->>UI: need_audio
            UI->>API: 上传音频
        end
        API->>ASR: 提交转写
        ASR-->>API: 带时间和说话人的句子
        API->>DB: 保存逐字稿
    end
    par 侧栏读取
        UI->>API: 刷新状态，逐字稿就绪即可阅读
    and 后台分析
        opt 缺少总结
            API->>Agent: 提供带编号的逐字稿
            Agent->>API: 按需请求人物画面
            API-->>UI: capture_faces
            UI->>API: 带框图片和候选头像
            API-->>Agent: 图片与候选编号
            Agent->>API: 提交说话人、摘要和章节草稿
            API->>DB: 一次发布全部分析结果
        end
    end
```

[侧栏](../extension/src/Workspace.vue)把阅读会话和浏览器活动页分开管理。切换标签页不会切走会话。[视频状态](../extension/src/video/useVideo.ts)用 `hasTranscript` 判断能否阅读，独立显示 `analysisStatus`。总结失败时，已保存的逐字稿仍可用。

[总结页](../extension/src/views/Summary.vue)先展示概述和核心看点。看点跳到原话，章节跳到开头，「看原文」只定位转写。旧视频继续使用原有摘要，不重新分析。

[章节缩略图](../extension/src/video/preview.ts)在章节进入视野时按会话的 `BV:CID` 匿名读取 B 站进度条预览。优先取本章第一条看点的原句中点，没有看点时取本章三分之一处。侧栏在本地裁图，不上传到后端。缺图时仍可通过章节时间跳转。

## 两个 Agent 如何工作

[pi-agent-core](../agent/src/agent.ts) 分别为两个任务创建 Agent。模型配置见[开发指南](development.md#服务端切换模型)。

- **分析**读取整份逐字稿，通过[分析工具](../agent/src/analysis/tools.ts)查看人物、选择头像和命名说话人。同一次分析提交概述、强调短语、看点和章节。看点与章节分别引用原句 ID，播放时间取自逐字稿。所有修改先写草稿，再[一起发布](../agent/src/analysis/publish.ts)。
- **问答**先[核对会话归属](../agent/src/routes/chat.ts)，再按问题[搜索或阅读原文](../agent/src/chat/evidence.ts)，必要时查看画面或联网搜索。回答可以引用本轮查到的句子，不能改写共享资料。

例如用户在 00:04 问「第 63 秒的板书和前面讲的内容有什么关系？」。问答 Agent 可以[请求 01:03 的画面](../agent/src/chat/vision.ts)，再查阅附近的原文。发送时的播放位置和需要查证的时间点可以不同。

[媒体请求](../agent/src/media/requests.ts)通过 SSE 发出，[回传时](../agent/src/media/routes.ts)核对一次性请求 ID、用户、视频和用途。音频上传中断时可由同视频的连接接手，人物采帧只在分析连接间转交。私人问答的画面只能由提问连接提供。

[独立解码器](../extension/src/video/frames.js)只采集原视频，不跳转主播放器。关闭「关联视频」会停用本轮问答的播放快照和画面工具，独立的人物分析仍可采帧。

## 哪些数据可以共享

- **视频资料**按 `BV:CID` 复用逐字稿、译文、总结、章节和说话人信息。每个分 P 独立处理。[后端](../agent/src/video/public.ts)核验游客播放权限、分 P 和音轨时长，明确受限时拒绝。
- **核验异常**时，例如后端收到 412，[已有会话](../agent/src/video/access.ts)仍可阅读。[扩展](../extension/src/video/submit.ts)可不带 Cookie 查询游客资料供后端校验。结果只供当前账号建立会话，不覆盖共享资料，也不能独立证明上传音频的来源。
- **私人会话**按账号和视频唯一。删除会话不删除共享资料。原帧会发送给模型，聊天历史只保存预览和时间。可选的 [Langfuse 追踪](development.md#langfuse-云端观测)可能包含原帧。

表结构和索引见 [Drizzle Schema](../agent/src/db/schema.ts)。[转写](../agent/src/video/transcript.ts)和[分析](../agent/src/analysis/pipeline.ts)在单个 Node 进程内复用进行中的任务。多实例部署需要额外协调任务和浏览器连接。

## 默认生产部署

```mermaid
flowchart LR
  Client["Chrome MV3 侧栏"] -->|HTTPS| Nginx
  subgraph Host["单机部署"]
    Nginx["主机 Nginx"] -->|"127.0.0.1:3100"| App["Fastify 容器 :3000"]
    App --> PG[("PostgreSQL :5432")]
    App --> Data[("媒体目录 /app/data")]
  end
  App --> Models["模型与 ASR 服务"]
  App -. 可选追踪 .-> Langfuse
```

[生产 Compose](../docker-compose.yml) 只在本机开放应用端口。音频和头像保存在挂载目录，转写成功后清理音频。头像通过[需登录的视频接口](../agent/src/routes/videos.ts)读取。
