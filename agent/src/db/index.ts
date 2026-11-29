// 数据库连接：pg 连接池 + Drizzle。
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { config } from "../config.ts";

export const pool = new Pool({ connectionString: config.databaseUrl });
export const db = drizzle(pool);
