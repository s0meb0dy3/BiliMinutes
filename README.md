# Bili Minutes

在 Chrome 侧栏读 B 站视频逐字稿、看章节总结，还能针对画面提问。

[下载最新版插件](https://github.com/s0meb0dy3/BiliMinutes/releases/latest) · [自行部署](deploy/README.md) · [开发指南](docs/development.md)

![Bili Minutes 使用界面](docs/images/readme-preview.png)

## 安装与使用

**使用官方服务**，无需配置服务器或 API Key：

1. 从 [Releases](https://github.com/s0meb0dy3/BiliMinutes/releases/latest) 下载插件 ZIP（不是 Source code）并解压。
2. 打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的文件夹。
3. 打开 B 站视频页，点击 Bili Minutes 图标，注册或登录后点击 **Minutes it!**。

已有旧版？用新版文件替换原目录内容，在扩展管理页点「重新加载」，再刷新视频页。

**使用自己的服务器和 API Key**，请按 [自部署指南](deploy/README.md) 构建配套插件，无需安装官方版。

## 边看边学

- **转写**：搜索逐字稿、对照译文，点击句子跳到对应时间。
- **总结**：先读概述，点核心看点回听原话。点章节缩略图从章首播放，点「看原文」只移动阅读位置。
- **聊天**：选中文字追问，或直接问「第 63 秒的板书写了什么？」。点击回答中的原文或缩略图回看视频。

仅支持你有权使用、游客可完整播放的公开视频。逐字稿和总结由观看同一视频的用户共享，聊天记录按账号隔离。问答默认关联播放位置，必要时会将视频画面发送给模型；可在提问前关闭「关联视频」。
