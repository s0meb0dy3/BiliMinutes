// Drizzle 表结构定义（唯一真相）。改这里 → db:generate 生成迁移 → db:migrate 执行。
import {
  pgTable, uuid, text, timestamp, jsonb, bigint, bigserial, index, uniqueIndex,
} from "drizzle-orm/pg-core";

// 用户
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 同一个 BV:CID 只保存一份视频资料，账号归属只记在会话上。
export const videos = pgTable("videos", {
  id: uuid("id").primaryKey().defaultRandom(),
  sourceKey: text("source_key").notNull().unique(),
  sourceUrl: text("source_url"),
  context: jsonb("context"),                        // 页面桥结构 {bvid,cid,part,title,owner,...}
  title: text("title"),
  status: text("status"),                           // awaiting_audio / audio_ready / transcribing / ready / failed
  error: text("error"),
  summary: text("summary"),                         // 中文概述，保留旧版的完整摘要
  summaryFocus: text("summary_focus"),              // 概述中要强调的连续短语
  highlights: jsonb("highlights").$type<{ text: string; cueId: string }[]>(), // 看点定位到原话
  chapters: jsonb("chapters").$type<{ title: string; cueId: string }[]>(), // 章节起点引用逐字稿，不保存模型生成的时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 会话（归属用户，新会话都指向视频；历史纯聊天记录保留但不再展示）
export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  videoId: uuid("video_id").references(() => videos.id, { onDelete: "set null" }),
  title: text("title"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("unique_user_video").on(t.userId, t.videoId),
  index("idx_conversations_video_id").on(t.videoId),
]);

// 消息（对话里的一条）；content 存完整消息对象（含 content 块数组）
// seq 单调递增，用来稳定排序（同一轮批量插入时 created_at 相同，不能靠它排序）
export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  seq: bigserial("seq", { mode: "number" }).notNull(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  role: text("role").notNull(),  // user / assistant / toolResult
  content: jsonb("content").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("idx_messages_conversation_id").on(t.conversationId)]);

// 逐字稿（1 视频 1 份）
export const transcripts = pgTable("transcripts", {
  id: uuid("id").primaryKey().defaultRandom(),
  videoId: uuid("video_id").notNull().unique().references(() => videos.id, { onDelete: "cascade" }),
  cues: jsonb("cues").notNull(),          // 句子级 [{id,speakerId,startMs,endMs,text}]
  fullText: text("full_text"),
  language: text("language"),
  speakers: jsonb("speakers"),            // { speakerId: "主持人" }（Agent update_speaker 写入）
  translations: jsonb("translations"),    // { "zh-CN": { cueId: 译文 } }
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 文件元数据（本体在磁盘，这里只存路径）；kind=audio|avatar|frame，头像用 label=speakerId
export const files = pgTable("files", {
  id: uuid("id").primaryKey().defaultRandom(),
  videoId: uuid("video_id").notNull().references(() => videos.id, { onDelete: "cascade" }),
  kind: text("kind"),                     // audio / avatar / frame
  label: text("label"),                   // 头像对应 speakerId，如 "0"
  path: text("path").notNull(),
  size: bigint("size", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("idx_files_video_id").on(t.videoId)]);
