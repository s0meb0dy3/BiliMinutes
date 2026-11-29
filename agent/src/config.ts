// 集中读取环境变量。运行脚本用 `--env-file`（或 process.loadEnvFile）加载 .env。
export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? "",
  jwtSecret: process.env.JWT_SECRET ?? "",
  deepseekApiKey: process.env.DEEPSEEK_API_KEY,
  tavilyApiKey: process.env.TAVILY_API_KEY,
  // 视频相关文件（音频/头像）根目录，DB 只存相对路径
  dataDir: process.env.DATA_DIR ?? "data",
  bailianApiKey: process.env.BAILIAN_API_KEY,
  bailianModel: process.env.BAILIAN_MODEL ?? "qwen-audio-3.1-asr-flash-filetrans",
  langfuse: {
    publicKey: process.env.LANGFUSE_PUBLIC_KEY,
    secretKey: process.env.LANGFUSE_SECRET_KEY,
    baseUrl: process.env.LANGFUSE_BASE_URL,
  },
};
