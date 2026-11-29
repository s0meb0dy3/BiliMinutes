// 鉴权中间件：校验 Authorization: Bearer <JWT>，把 userId 挂到 req 上。
import type { FastifyReply, FastifyRequest } from "fastify";
import { verifyToken } from "../auth.ts";

// 给 FastifyRequest 增加 userId 字段
declare module "fastify" {
  interface FastifyRequest {
    userId?: string;
  }
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return reply.code(401).send({ error: { code: "unauthorized", message: "未登录" } });
  try {
    req.userId = await verifyToken(token);
  } catch {
    return reply.code(401).send({ error: { code: "unauthorized", message: "token 无效或已过期" } });
  }
}
