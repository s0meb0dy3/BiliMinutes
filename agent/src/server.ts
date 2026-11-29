// Fastify 入口：注册路由、启动监听、优雅关闭。
import Fastify from "fastify";
import { config } from "./config.ts";
import { pool } from "./db/index.ts";
import { healthRoutes } from "./routes/health.ts";
import { authRoutes } from "./routes/auth.ts";
import { conversationsRoutes } from "./routes/conversations.ts";
import { chatRoutes } from "./routes/chat.ts";

const app = Fastify({ logger: true });

await app.register(healthRoutes);
await app.register(authRoutes);
await app.register(conversationsRoutes);
await app.register(chatRoutes);

try {
  await app.listen({ port: config.port, host: "127.0.0.1" });
  console.log(`服务已启动：http://127.0.0.1:${config.port}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

// 优雅关闭：先关 HTTP，再关数据库连接池
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
