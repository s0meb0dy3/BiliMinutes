// 验证 get_video_info：带全字段 context 正常返回；旧的最小 context 缺字段返回“暂无”。
import { eq } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import { videos } from "../src/db/schema.ts";
import { createVideoTools } from "../src/tools.ts";

const key1 = `TEST:INFO:${Date.now()}`;
const [v1] = await db.insert(videos).values({
  sourceKey: key1,
  title: "测试标题",
  status: "ready",
  context: {
    title: "测试标题",
    owner: "某UP",
    ownerMid: "123",
    ownerBio: "我是UP主简介",
    ownerVerify: "官方认证",
    description: "这是一段视频简介",
    duration: 3600,
    partTitle: "第一期",
  },
}).returning();
const info = createVideoTools(v1.id).find((t) => t.name === "get_video_info")!;
console.log("has get_video_info:", Boolean(info));
const r: any = await info.execute("t1", {} as any);
console.log("---- 全字段 ----");
console.log(r.content[0].text);
console.log("details:", JSON.stringify(r.details));

const key2 = `TEST:INFO2:${Date.now()}`;
const [v2] = await db.insert(videos).values({
  sourceKey: key2, title: "老标题", status: "ready", context: { owner: "老UP" },
}).returning();
const i2 = createVideoTools(v2.id).find((t) => t.name === "get_video_info")!;
const r2: any = await i2.execute("t2", {} as any);
console.log("---- 旧的最小 context ----");
console.log(r2.content[0].text.replace(/\n/g, " | "));
console.log("details:", JSON.stringify(r2.details));

await db.delete(videos).where(eq(videos.id, v1.id));
await db.delete(videos).where(eq(videos.id, v2.id));
console.log("done");
process.exit(0);
