// 集中读取环境变量。运行脚本用 `--env-file`（或 process.loadEnvFile）加载 .env。
export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? "",
  jwtSecret: process.env.JWT_SECRET ?? "",
  deepseekApiKey: process.env.DEEPSEEK_API_KEY,
  tavilyApiKey: process.env.TAVILY_API_KEY,
  langfuse: {
    publicKey: process.env.LANGFUSE_PUBLIC_KEY,
    secretKey: process.env.LANGFUSE_SECRET_KEY,
    baseUrl: process.env.LANGFUSE_BASE_URL,
  },
};
