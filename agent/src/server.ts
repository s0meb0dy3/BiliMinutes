// Fastify 入口：注册路由、启动监听、优雅关闭。
import Fastify from "fastify";
import { config } from "./config.ts";
import { pool } from "./db/index.ts";
import { healthRoutes } from "./routes/health.ts";
import { authRoutes } from "./routes/auth.ts";
import { conversationsRoutes } from "./routes/conversations.ts";
import { chatRoutes } from "./routes/chat.ts";
import { videosRoutes } from "./routes/videos.ts";

import { initTracing, shutdownTracing } from "./tracing.ts";

initTracing();
const app = Fastify({ logger: true, bodyLimit: 512 * 1024 * 1024 });

// 音频原始二进制：作为流交给路由自己写入磁盘（不整体读进内存）
app.addContentTypeParser("audio/mp4", (_req, payload, done) => done(null, payload));

await app.register(healthRoutes);
await app.register(authRoutes);
await app.register(conversationsRoutes);
await app.register(chatRoutes);
await app.register(videosRoutes);

try {
  await app.listen({ port: config.port, host: config.host });
  console.log(`服务已启动：http://${config.host}:${config.port}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

// 优雅关闭：先关 HTTP，再关数据库连接池
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await shutdownTracing();
    await pool.end();
    process.exit(0);
  });
}
