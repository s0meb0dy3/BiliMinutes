-- 保留最近使用的会话，并按原消息 seq 合并历史。纯聊天不参与合并。
LOCK TABLE conversations, messages IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
CREATE TEMP TABLE conversation_merge ON COMMIT DROP AS
SELECT id, first_value(id) OVER (
  PARTITION BY user_id, video_id ORDER BY updated_at DESC, created_at DESC, id
) AS keeper FROM conversations WHERE video_id IS NOT NULL;--> statement-breakpoint
UPDATE messages SET conversation_id = mapping.keeper
FROM conversation_merge mapping
WHERE messages.conversation_id = mapping.id AND mapping.id <> mapping.keeper;--> statement-breakpoint
DELETE FROM conversations USING conversation_merge mapping
WHERE conversations.id = mapping.id AND mapping.id <> mapping.keeper;--> statement-breakpoint
DROP INDEX "idx_conversations_user_id";--> statement-breakpoint
CREATE UNIQUE INDEX "unique_user_video" ON "conversations" USING btree ("user_id","video_id");
