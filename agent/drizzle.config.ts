import { defineConfig } from "drizzle-kit";

// 读取根目录 .env（agent/ 的上一级）
process.loadEnvFile("../.env");

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
