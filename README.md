# Bili Minutes

把 B 站视频变成可阅读、可提问的 Minutes。

![Bili Minutes 使用界面](docs/images/readme-preview.png)

## 功能

- **一键生成 Minutes**：识别当前 B 站视频，后台生成逐字稿、说话人和总结
- **逐字稿**：自动分段、标注时间戳和说话人
- **视频总结**：提炼视频的关键观点和内容
- **视频对话**：围绕当前视频提问，回答可以引用逐字稿片段
- **播放联动**：点击逐字稿句子，跳到视频对应位置并高亮
- **资料复用**：同一个视频的分析结果会被复用，不需要重复生成

## 怎么使用

### 1. 下载扩展

1. 从 [Releases](https://github.com/s0meb0dy3/BiliMinutes/releases/latest) 下载最新的扩展 ZIP 并解压。
2. 打开 `chrome://extensions`，开启右上角的「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择解压后的文件夹。
4. 打开 B 站视频页，点击工具栏里的 Bili Minutes 图标。
5. 首次使用先注册或登录，然后点击 **Minutes it!**。

生成过程中可以先切到「聊天」提问，不需要等总结完成。

### 2. 自己部署并填写 Key

如果需要使用自己的后端：

```bash
git clone https://github.com/s0meb0dy3/BiliMinutes.git
cd BiliMinutes
cp deploy/production.env.example .env
```

在 `.env` 中至少填写：

- `DEEPSEEK_API_KEY`
- `BAILIAN_API_KEY`
- `JWT_SECRET`
- `POSTGRES_PASSWORD`

然后启动：

```bash
docker compose up -d --build
```

最后把 `extension/src/api.js` 里的 `API_BASE` 改成你的后端地址，并在
`extension/manifest.json` 的 `host_permissions` 中加入你的域名，重新加载扩展。

公网部署时，用 Nginx 或 Caddy 把域名反向代理到 `127.0.0.1:3100` 即可。
