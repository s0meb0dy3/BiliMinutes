// Drizzle 表结构定义（唯一真相）。改这里 → db:generate 生成迁移 → db:migrate 执行。
import {
  pgTable, uuid, text, timestamp, jsonb, integer, bigint, index,
} from "drizzle-orm/pg-core";

// 用户
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 会话（一次视频分析对话）
export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: text("title"),
  sourceUrl: text("source_url"),
  status: text("status"),        // none / processing / ready / failed
  summary: text("summary"),      // 中文摘要
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("idx_conversations_user_id").on(t.userId)]);

// 消息（对话里的一条）；content 是内容块数组（JSONB）
export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  role: text("role").notNull(),  // user / assistant / toolResult
  content: jsonb("content").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("idx_messages_conversation_id").on(t.conversationId)]);

// 逐字稿（一个会话一份）
export const transcripts = pgTable("transcripts", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversationId: uuid("conversation_id").notNull().unique().references(() => conversations.id, { onDelete: "cascade" }),
  cues: jsonb("cues").notNull(),          // [{id,speakerId,startMs,endMs,text}]
  fullText: text("full_text"),
  language: text("language"),
  durationMs: integer("duration_ms"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 文件元数据（本体在磁盘，这里只存路径）
export const files = pgTable("files", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  kind: text("kind"),                     // audio / screenshot / avatar / export
  path: text("path").notNull(),
  size: bigint("size", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("idx_files_conversation_id").on(t.conversationId)]);
