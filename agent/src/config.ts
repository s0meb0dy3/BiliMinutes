// 集中读取环境变量。运行脚本用 `--env-file`（或 process.loadEnvFile）加载 .env。
export const config = {
  // 本地默认只监听回环地址；容器内由 Compose 设置为 0.0.0.0。
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? "",
  jwtSecret: process.env.JWT_SECRET ?? "",
  // 视频相关文件（音频/头像）根目录，DB 只存相对路径
  dataDir: process.env.DATA_DIR ?? "data",
};

export function checkServerConfig(settings = config) {
  if (!settings.databaseUrl.trim()) throw new Error("未配置 DATABASE_URL");
  if (!settings.jwtSecret.trim() || settings.jwtSecret === "replace_with_a_long_random_secret") {
    throw new Error("请配置独立的 JWT_SECRET");
  }
}

// 只在第一个冒号处分隔，保留模型名本身的版本标识。
export function parseModel(name: string, value: string) {
  const match = /^([^:\s]+):(\S+)$/.exec(value);
  if (!match) throw new Error(`${name} 格式应为 服务商:模型名`);
  return { provider: match[1], id: match[2] };
}
