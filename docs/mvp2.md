# MVP2 设计：B 站音频 → 百炼转写 → Agent 工具推断说话人/摘要/头像

> 这是 **MVP-2 的最终设计**（讨论定稿，已落地 2-0~2-6）。落地切片见第 10 节。
> 参考实现：`~/projects/bilibili`（VideoTrace 0.6.0）。原则沿用 `AGENTS.md`：**最简单直接的实现、不写多余兜底、中文注释**。

## 1. 一句话

**贴一个 B 站单 P 链接 → 扩展在页面里取音频并上传 → 后端用百炼转写（带说话人编号）→ 跑一个 Pi Agent，Agent 用工具按需转写 / 推断说话人 / 写摘要 / 抓头像 → 结果落库 → 前端「转写 / 总结」页展示，并可基于逐字稿多轮问答。**

## 2. 核心设计决策（讨论定稿）

| # | 决策 | 说明 |
|---|---|---|
| 1 | **媒体全在扩展，服务端零下载/零 ffmpeg/零人脸** | 音频由扩展在 B 站页面环境取（借页面登录态 + CDN 来源），截帧也在页面 `<video>`+`<canvas>` 完成，人脸检测放浏览器（MediaPipe）。服务端只做转写、Agent、DB |
| 2 | **只用百炼转写** | `BAILIAN_MODEL=qwen-audio-3.1-asr-flash-filetrans`，`diarization_enabled: true` 自带说话人分离 |
| 3 | **转写做成工具 `transcribe`（读库缓存）** | 库里有逐字稿→直接返回；没有→跑百炼→落库→返回。多用户同视频只转一次 |
| 4 | **推断说话人 / 摘要 / 头像也是工具** | `update_speaker` / `update_summary` / `inspect_faces`；"分析"不是独立管线，就是一次带工具的 `/chat` |
| 5 | **每回合都能调工具** | 每个视频会话的每轮 `/chat` 都带全套工具，可随时改标签/补摘要/换头像/再取逐字稿 |
| 6 | **transcribe 返回全文（句子级）** | 工具结果给模型完整 cues（带 id/时间戳/speakerId）；音频转写成功后**立刻删除音频文件** |
| 7 | **分段：句子级存储 + 段落级展示 + 句子级喂模型** | 见第 6 节 |
| 8 | **头像由扩展裁剪（方案 A）** | 扩展 canvas 裁 128×128 随帧回传，服务端只存文件，不引图像库 |
| 9 | **扩展分两层做** | 先音频主链，头像二期简化，见第 8 节 |

## 3. 总体架构

```mermaid
flowchart LR
  subgraph Ext["Chrome 扩展（B 站页面 + 侧栏）"]
    PB["页面桥 bridge<br/>读 context / playurl 音轨 / 截帧"]
    AL["audio-loader<br/>分片取音频"]
    FC["face-capture<br/>MediaPipe 本地检测 + 裁头像"]
  end
  subgraph Srv["后端 Fastify"]
    C["/chat (SSE)<br/>带工具跑 Agent"]
    ASR["transcribe 工具<br/>百炼 ASR + 读库缓存"]
    TOOLS["update_speaker / update_summary<br/>inspect_faces / web_search"]
  end
  DB[("Postgres")]
  DISK[("data/ 文件")]

  PB -->|"音频 m4a"| AL -->|"POST /videos/:id/audio"| C
  C --> ASR
  C --> TOOLS
  TOOLS -->|"SSE: capture_faces"| FC -->|"POST /videos/:id/faces"| C
  C --> DB
  C --> DISK
```

**为什么这么拆**：B 站音轨有 Referer 防盗链，页面里 `fetch` 天然带对来源；截帧只有播放器能做；人脸放浏览器则 2C2G 服务器零压力，也不用装 ffmpeg/tfjs。

## 4. 与参考实现 `~/projects/bilibili` 的对应

| 能力 | 参考文件 | 本项目 |
|---|---|---|
| 页面取 context / 音轨 / 截帧 | `extension/bridge.js` | 取音频子集照搬；截帧二期简化 |
| 音频分片 | `extension/audio-loader.js` | 照搬 |
| 本地人脸检测 | `extension/face-capture.js` + `vendor/mediapipe/` | 照搬检测，**去掉** `face-evidence.js` 的轨迹/对比图 |
| 头像文字兜底 | `extension/avatar.js` | 照搬 |
| 百炼转写 | `agent/asr-service.ts` | 逻辑照搬，包成 `transcribe` 工具并落库 |
| ASR→cues / 分段 | `extension/transcript.js`（`normalizeTranscript`/`paragraphize`） | 照搬（前后端共用） |
| Agent 提示词 + 运行 | `agent/runner.ts` | 简化后照搬（Pi `Agent` + tools） |
| 工具定义 | `agent/tools.ts` | 简化后照搬（见 5.3） |
| 采帧 RPC | `agent/face-broker.ts` | 简化后照搬（requestId 配对） |
| 任务状态/并发/SSE | `agent/core/*` | **大幅简化**：不加任务表、不做事件回放，SSE 复用现有 `/chat` |

## 5. 数据模型

```
videos
  id           uuid PK
  source_key   text UNIQUE NOT NULL   -- 单P: `${bvid}:${cid}`
  source_url   text
  context      jsonb                  -- 页面桥结构 {bvid,cid,part,title,owner,uploader,key}
  title        text
  status       text                   -- awaiting_audio / audio_ready / transcribing / ready / failed
  error        text
  summary      text                   -- Agent update_summary 写入
  created_at   timestamptz

transcripts（1 视频 1 份）
  id           uuid PK
  video_id     uuid FK -> videos.id UNIQUE NOT NULL   -- 唯一索引 = 并发转写兜底
  cues         jsonb NOT NULL         -- 句子级 [{id,speakerId,startMs,endMs,text}]
  full_text    text                   -- 拼接全文
  language     text
  speakers     jsonb                  -- { speakerId: "主持人" }（update_speaker 写入）
  created_at   timestamptz

files（本体在磁盘）
  id / video_id / kind(audio|avatar|frame) / label / path / size / created_at
  -- 头像: kind=avatar, label=speakerId；音频: kind=audio（转写成功后删除）

conversations
  ... 既有字段 + video_id uuid FK -> videos.id（可空，空=纯聊天）
messages
  ... 不变
```

- **视频分析全局共享**：按 `source_key` 去重，转写/摘要/头像多用户多会话复用。
- 说话人在 `transcripts.speakers`；头像在 `files(kind=avatar,label=speakerId)`。

## 6. 分段策略（重要，已定）

| 层 | 粒度 | 做法 |
|---|---|---|
| **存储** | **句子**（ASR `sentences[]` → cue） | 每句带 `begin_time/end_time/speaker_id`，最细最可靠，不合并；`cue.id` 用稳定序号 |
| **展示** | **段落** | 复用 `paragraphize`：先按说话人轮次切，轮次内按 ~250 字合并、**整句不切** |
| **喂模型** | **句子级全文** | `transcribe` 返回带 `id/时间/speakerId` 的整段，模型才能 `[[cue:id]]` 引用并按说话人推断 |

- 音频不需要自己切块：百炼单文件支持 12h/2GB，≤2h 直接整段上传。
- cue id 稳定（句子序号），引用/跳转都靠它。

## 7. 工具与 Agent 流程

### 7.1 工具清单（尽量沿用 `agent/tools.ts` 逻辑）

| 工具 | 参数 | 行为 |
|---|---|---|
| `transcribe` | 无（绑定当前 video） | **读库缓存**：有逐字稿直接返回；无则跑百炼 ASR→落库→返回**句子级全文**；成功后**删除音频文件** |
| `get_video_info` | 无（绑定当前 video） | 读 `videos.context` 返回**标题 / UP主(名称/简介/认证) / 视频简介 / 时长 / 分P**；缺字段返回“暂无”。动态信息走工具、不进 system prompt |
| `update_speaker` | `speakerId, label?, candidateId?` | 更新标签到 `transcripts.speakers`；`candidateId` 选头像时写 `files(kind=avatar)`（null 移除） |
| `update_summary` | `summary` | 写 `videos.summary` |
| `inspect_faces` | `startMs, endMs`（≤20s） | 经 SSE 请扩展在区间内**每 1s 采样**帧、MediaPipe 检测人脸，从有脸帧挑最多 **3 张**画框标注（全局连续编号 c1、c2…）；返回候选 `candidateId` + 带框图；规则照搬（仅本次有效、只能用已展示候选、同候选不给两人） |
| `web_search` | `query` | Tavily（复用现有工具） |
| ~~`view_frames`~~ | — | 一期不做（回答内嵌图用的） |

### 7.2 `transcribe` 的缓存与并发

```
transcribe(videoId):
  t = SELECT * FROM transcripts WHERE video_id = ?
  if t: return 全文（cached，0 成本）
  if (lock[videoId]) await lock[videoId]           // 单视频去重：别人正在转就等它
  else:
    lock[videoId] = runASR()
    cues = 百炼 → normalize
    INSERT transcripts(...)（靠 video_id 唯一索引兜底）
    files 删 audio
    return 全文
```

- **并发去重**：进程内 `Map<videoId, Promise>`，避免两个用户同时触发双倍转写；DB `video_id` 唯一索引兜底。
- **立即落库**：一产出 cues 就写 `transcripts`，保证「转写页」不依赖模型后续行为。

### 7.3 一次「分析视频」= 一轮 `/chat`

没有单独的"分析任务管线"：前端发一条默认消息，Agent 先 `transcribe`，再 `update_speaker`/`update_summary`（头像则 `inspect_faces`）。

```mermaid
sequenceDiagram
  participant U as 用户/扩展
  participant S as 服务端(/chat)
  participant M as 模型
  participant B as 百炼
  participant E as 扩展(页面)
  U->>S: POST /chat {conversationId, text:"分析这个视频…"}
  S-->>U: SSE: status/thinking…
  M->>S: 调 transcribe
  S->>B: 缓存未命中→ASR（policy→OSS→提交→轮询）
  S-->>U: SSE: asr 转写中
  S->>S: 落库 cues，删音频
  S->>M: 返回句子级全文
  M->>S: update_summary / update_speaker
  S->>S: 写 DB，SSE: summary_updated / speaker_updated
  M->>S: inspect_faces(段)
  S-->>E: SSE: capture_faces{requestId,times}
  E->>S: POST /videos/:id/faces{frames,evidence}
  S->>M: 候选编号 + 全图
  M->>S: update_speaker{candidateId}
  S->>S: 候选头像写盘 files(kind=avatar,label=speakerId)
  M->>S: 最终回复
  S-->>U: SSE: text/done
```

### 7.4 上下文策略（避免逐字稿撑爆历史）

- **system prompt 完全静态**（不含视频标题/摘要等变量），视频动态信息（标题/UP主/简介）改由 `get_video_info` 工具按需返回——这样 system prompt + 工具定义这段长前缀可**跨会话/跨轮命中前缀缓存**（动态内容若写进 system prompt 会让缓存从第一个 token 分叉）。
- 所有视频会话注册**同一套工具**（不能按数据有无增减工具，否则工具 schema 不同也会破坏前缀缓存）。
- 模型需要原文时调 `transcribe`（缓存命中，不花钱），当轮工具结果给全文。
- **落库的 `messages` 里，把 `transcribe` 工具结果替换成简短标记**（如 `{cached, cueCount}`），避免历史每轮携带几万字；下轮需要再读就重调（缓存）。
- 系统提示硬规则：**回答任何涉及视频内容的问题前，必须先调用 `transcribe`**，防止模型不转写就瞎答。

### 7.5 图片与文件的存储边界（重要）

| 图片/文件 | 持久化 | 存哪里 | 生命周期 |
|---|---|---|---|
| `inspect_faces` 抓的帧（带编号全图、对照图） | ❌ 否 | 服务端**内存**；作为**下一次模型请求的图片附件**注入 | 模型看完即删；不写 DB / 磁盘 / Langfuse / 消息历史 |
| 未被选中的候选帧 | ❌ 否 | 不存 | 丢弃 |
| 选中头像（扩展裁好的 128×128） | ✅ 是 | 磁盘 `data/files/<videoId>/avatar-<speakerId>.jpg` + DB `files(kind=avatar,label=speakerId,path)` | 长期（很小，~5–15KB） |
| 音频 | 临时 | `files(kind=audio)` | 转写成功即删 |

要点：
- 帧图只是"给模型看的临时证据"，**绝不持久化**；否则会把 base64 塞满 `messages.content`，历史每轮都变大。
- 持久化 `messages` 前**剥掉 image 块**，只留文本工具结果（如候选编号）；需要再看，就再调 `inspect_faces`。
- 头像要长期展示 → 落成文件、DB 只存路径；服务端不引图像库（裁剪在扩展完成）。
- 扩展回传 faces 时，对每个候选附带一张小头像（base64）；服务端内存里缓存 `candidateId → 头像`，`update_speaker` 选中时直接写盘。

## 8. 扩展端能力（分两层，只做必要的）

**第一层（音频主链，必做）**
- 内容脚本（视频页注入，做消息中转）。
- 页面注入脚本（MAIN world）：只读 `__INITIAL_STATE__`（bvid/cid/title/owner）+ `audioInfo`/`audioChunk` 拉音轨。
- 侧栏：上传音频（Blob→`POST /videos/:id/audio`）+ 订阅 `/chat` SSE + 渲染转写/总结。

**第二层（头像，二期，简化）**
- 页面注入加 `captureFrames`（区间内每 1s seek `<video>` + canvas 截帧）。
- `face-capture`：MediaPipe `FaceDetector` 只做"检测方框"；**裁头像用 canvas 128×128**，随帧 `faces[].avatar`(base64) 回传；整图用 canvas 画框 + 编号。
- **砍掉** `face-evidence.js`（轨迹对比图/像素相似度）——`inspect_faces` 只返回最多 3 张"带编号带框图"。

**相对参考可砍**：`face-evidence.js`、`view_frames`/`[[frame]]`、多帧连续采样、事件回放、任务磁盘持久化、session trace。

## 9. 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/videos` | `{sourceUrl, context}` → 建/复用 video，`202 {video:{id,status}}` |
| POST | `/videos/:id/audio` | `audio/mp4` 原始二进制 → 存文件，`status=audio_ready` |
| GET | `/videos/:id` | `{video:{id,title,status,summary,error,hasTranscript}}` |
| GET | `/videos/:id/transcript` | `{transcript:{cues,fullText,language,speakers,avatars}}` |
| GET | `/videos/:id/files/:fileId` | 头像/音频等二进制（登录可读该视频产物） |
| POST | `/videos/:id/faces` | 扩展回传采帧 `{requestId,frames,evidence}`，交给等待中的 `inspect_faces` |
| POST | `/conversations` | 既有；新增可传 `videoId` |
| POST | `/chat` | 既有 SSE；视频会话自动带全套工具；SSE 增 `asr`、`capture_faces` 事件 |

- 取消：SSE 断开即 `abort` 当前回合（不做单独 cancel 接口）。
- SSE 事件沿用现有 `thinking/text/tool/tool_end/done/error`，新增 `asr`、`transcript_ready`、`speaker_updated`、`summary_updated`、`capture_faces`。

## 10. 实施切片（每步可验证）

| 切片 | 内容 | 验证 |
|---|---|---|
| **2-0** | schema 迁移：`videos`、`transcripts`(挂 video)、`files`(挂 video+label)、`conversations.video_id` | `db:migrate` 通过 |
| **2-1** | `POST /videos` + `/videos/:id/audio`；扩展 bridge(audio) + audio-loader 上传 | 贴链接→上传，服务端存下 m4a |
| **2-2** | `transcribe` 工具：百炼全链路 + 读库缓存 + 落库 + 删音频 | 工具跑出带 speakerId 的 cues，库里可见 |
| **2-3** | `/chat` 接视频工具 + system prompt；「转写」页（paragraphize 段落化渲染） | 页面上看到逐字稿 |
| **2-4** | `update_summary` + `web_search` → `videos.summary`；「总结」页 | 出摘要 |
| **2-5** | 视频问答：system prompt 带 summary、模型按需 `transcribe` 取原文 | 能基于视频连续追问 |
| **2-6** | `inspect_faces`（区间≤20s，每1s采样，最多3张带框图）+ `update_speaker`（标签/头像）+ 扩展 MediaPipe 检测/画框/裁头像；转写页段落化 + 头像 + 句子/`[[cue:id]]` 点击跳转 | 转写页按说话人分段显示头像；点句子跳到原视频时间 |

**状态**：2-0~2-6 均已实现（`agent/scripts/verify-2-6.ts` 覆盖工具层，真实 Chrome 端到端待人工验收）。

## 11. 环境变量 & 部署

```
BAILIAN_API_KEY=        # 只放 .env（gitignore），勿提交；已泄露过就轮换
BAILIAN_MODEL=qwen-audio-3.1-asr-flash-filetrans
DATA_DIR=./data         # files 根目录
TAVILY_API_KEY=         # 已有，web_search 用
# 模型配置沿用现有 agent（DEEPSEEK_API_KEY 等）
```

- 部署机**不需要 ffmpeg**；2C2G 只跑 Node + 百炼网络调用，压力小。
- 头像/音频文件走 `data/`，nginx `/files/` 可指向同目录。

## 12. 风险与不做

**风险**
- B 站 playurl/音轨依赖页面登录态与防盗链；个别视频取不到音轨 → 提示重试。
- 百炼 ≤2h（单文件上限 12h/2GB）；`speaker_id` 是句子级匿名聚类，可能过分割（实测 2 人被分成 3 个 speaker），不保证跨请求一致。**音频直接上传原始音轨即可，无需转单声道（已实测）**。
- 采帧 RPC 依赖扩展在线；中途关侧栏 → `inspect_faces` 返回 `unavailable`，Agent 基于已有资料回答。
- 头像"说话人↔人脸"是启发式，可能错（画外音/同框/切镜）。

**不做**
- ❌ 服务端下载视频/音频、ffmpeg、tfjs 人脸
- ❌ 人脸身份识别、唇形/主动说话人检测
- ❌ 多平台 / 多 P / 番剧 / 直播 / 翻译 / 实时
- ❌ 一期不做 `view_frames`（回答内嵌截图）、事件回放、任务磁盘持久化

## 13. 可行性验证（2026-11-29 实测）

用视频 `BV1mRsh6AETT`（85s，2 人）在本机实测，核心链路均可跑通：

| 环节 | 结果 |
|---|---|
| 取视频信息 | `view` 接口（免 WBI，带 UA/Referer）返回 cid=`43738988856`、85s、UP 名 |
| 取音频 | `playurl`（带 buvid + UA/Referer）拿到音轨并成功下载：1.15MB AAC 44.1k 立体声，84.96s |
| 截帧 | 从视频流 5s 处截出 640×360 帧 |
| 人脸检测 | MediaPipe Tasks FaceDetector（参考项目自带 `blaze_face_short_range.tflite`）检出 2 脸，裁出 128×128 头像 |
| 百炼转写 | `qwen-audio-3.1-asr-flash-filetrans` + `diarization_enabled`：29 句、3 个 speaker，带毫秒时间戳 |

结论：`transcribe`（policy→OSS→提交→轮询→说话人分离）与 `inspect_faces`（截帧→检测→裁头像）的核心均实证可行。
**音频直接上传原始立体声即可，无需在扩展里转单声道**（已实测一致）。

## 14. 参考资料

- 参考实现 `~/projects/bilibili`：从 `agent/runner.ts`、`agent/tools.ts`、`agent/asr-service.ts`、`extension/bridge.js`、`extension/face-capture.js`、`extension/transcript.js` 看起。
- 百炼录音文件识别：<https://www.alibabacloud.com/help/en/model-studio/paraformer-recorded-speech-recognition-restful-api>
- 百炼上传本地文件换临时 URL：<https://help.aliyun.com/zh/model-studio/get-temporary-file-url>
- 测试视频清单：`docs/video-benchmarks.md`
