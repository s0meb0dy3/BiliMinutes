// 鉴权路由：注册 / 登录 / 取当前用户。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { users } from "../db/schema.ts";
import { signToken } from "../auth.ts";
import { requireAuth } from "../middleware/auth.ts";

const registerBody = z.object({ email: z.email(), password: z.string().min(8) });
const loginBody = z.object({ email: z.email(), password: z.string().min(1) });

const badBody = { error: { code: "invalid_body", message: "email 或 password 不合法" } };

export async function authRoutes(app: FastifyInstance) {
  // 注册
  app.post("/auth/register", async (req, reply) => {
    const parsed = registerBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(badBody);
    const { email, password } = parsed.data;

    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing.length) return reply.code(409).send({ error: { code: "email_exists", message: "邮箱已注册" } });

    const passwordHash = await bcrypt.hash(password, 10);
    const [user] = await db.insert(users).values({ email, passwordHash }).returning({ id: users.id, email: users.email });

    const token = await signToken(user.id, user.email);
    return reply.code(201).send({ token, user });
  });

  // 登录
  app.post("/auth/login", async (req, reply) => {
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(badBody);
    const { email, password } = parsed.data;

    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return reply.code(401).send({ error: { code: "invalid_credentials", message: "邮箱或密码错误" } });
    }

    const token = await signToken(user.id, user.email);
    return reply.send({ token, user: { id: user.id, email: user.email } });
  });

  // 当前用户（需要 token）
  app.get("/auth/me", { preHandler: requireAuth }, async (req) => {
    const [user] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, req.userId!)).limit(1);
    return { user };
  });
}
