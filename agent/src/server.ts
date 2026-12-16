// Fastify 入口：注册路由、启动监听、优雅关闭。
import Fastify from "fastify";
import { checkServerConfig, config } from "./config.ts";
import { checkModelKeys, taskModels } from "./ai/models.ts";
import { selectASR } from "./ai/asr/index.ts";
import { pool } from "./db/index.ts";
import { healthRoutes } from "./routes/health.ts";
import { authRoutes } from "./routes/auth.ts";
import { conversationsRoutes } from "./routes/conversations.ts";
import { chatRoutes } from "./routes/chat.ts";
import { videosRoutes } from "./routes/videos.ts";
import { mediaRoutes } from "./media/routes.ts";

import { initTracing, shutdownTracing } from "./tracing.ts";

// 监听端口前检查配置，启动日志只显示选中的模型，不打印密钥。
checkServerConfig();
checkModelKeys();
const asr = selectASR(process.env);
for (const [task, model] of Object.entries({ ...taskModels, asr })) {
  console.log(`${task}: ${model.provider}:${model.id}`);
}
initTracing();
const app = Fastify({ logger: true, bodyLimit: 512 * 1024 * 1024 });

// 音频原始二进制：作为流交给路由自己写入磁盘（不整体读进内存）
app.addContentTypeParser("audio/mp4", (_req, payload, done) => done(null, payload));

// 旧插件不会响应新版媒体请求，创建任务前就提示升级。
app.addHook('preHandler', async (req, reply) => {
  if (req.method === 'POST' && ['/videos', '/videos/:id/analyze', '/chat'].includes(req.routeOptions.url ?? '') && req.headers['x-bili-api'] !== '2') {
    return reply.code(426).send({ error: { message: '请更新 Bili Minutes 插件后重试' } });
  }
});

await app.register(healthRoutes);
await app.register(authRoutes);
await app.register(conversationsRoutes);
await app.register(chatRoutes);
await app.register(videosRoutes);
await app.register(mediaRoutes);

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
