import { defineConfig } from "drizzle-kit";
import { existsSync } from "node:fs";

// 本地从 agent/ 的上一级读取 .env；容器里已由 Compose 注入 DATABASE_URL。
if (!process.env.DATABASE_URL && existsSync("../.env")) process.loadEnvFile("../.env");

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
