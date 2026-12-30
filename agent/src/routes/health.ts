// 健康检查路由
import type { FastifyInstance } from "fastify";
import { pool } from "../db/index.ts";

export async function healthRoutes(app: FastifyInstance) {
  app.get("/health", async (_, reply) => {
    try {
      await pool.query('SELECT source_key, summary_focus, highlights, chapters FROM videos LIMIT 0');
      return { ok: true, apiVersion: 2 };
    } catch {
      return reply.code(503).send({ ok: false, error: { message: "数据库未就绪，请稍后重试" } });
    }
  });
}
