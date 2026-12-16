import { z } from "zod";

// 不使用浏览器的登录态。只允许游客能够播放完整音轨的普通公开视频。
const viewSchema = z.object({
  bvid: z.string(), title: z.string(), desc: z.string(), state: z.literal(0),
  owner: z.object({ name: z.string(), mid: z.number() }),
  rights: z.object({ pay: z.literal(0), ugc_pay: z.literal(0), no_share: z.literal(0),
    arc_pay: z.literal(0), ugc_pay_preview: z.literal(0) }),
  pages: z.array(z.object({ cid: z.number(), page: z.number(), duration: z.number().positive(), part: z.string() })),
});

async function anonymousGet(path: string) {
  const response = await fetch(`https://api.bilibili.com/x/${path}`, {
    headers: { Referer: "https://www.bilibili.com/", "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 412 || response.status === 429 || response.status >= 500) throw new Error(`B 站资料服务 HTTP ${response.status}`);
  if (!response.ok) return null;
  const body = await response.json();
  if (body.code === -412) throw new Error("B 站资料服务暂不可用");
  return body.code === 0 ? body.data : null;
}

const videoKey = /^(BV[\w]{10}):(\d+)$/;

// 只提取所选分 P 的必要资料，来源由调用方区分，浏览器声明不能用作公开证明。
export function videoContext(key: string, metadata: unknown, playback: unknown) {
  const match = videoKey.exec(key);
  if (!match) return null;
  const [, bvid, cid] = match;
  const view = viewSchema.safeParse(metadata);
  if (!view.success || view.data.bvid !== bvid) return null;
  const page = view.data.pages.find(item => String(item.cid) === cid);
  if (!page) return null;
  const play = z.object({ hasAudio: z.literal(true), preview: z.literal(false), timelength: z.number() }).safeParse(playback);
  if (!play.success || play.data.timelength < page.duration * 1000 - 1000) return null;
  return {
    key, bvid, cid, title: view.data.title, description: view.data.desc,
    part: page.page, partTitle: page.part, duration: page.duration,
    owner: view.data.owner.name, ownerMid: String(view.data.owner.mid),
    url: `https://www.bilibili.com/video/${bvid}?p=${page.page}`,
  };
}

export async function checkPublicVideo(key: string) {
  const match = videoKey.exec(key);
  if (!match) return null;
  const [, bvid, cid] = match;
  const view = await anonymousGet(`web-interface/view?bvid=${bvid}`);
  if (!viewSchema.safeParse(view).success) return null;
  const play = await anonymousGet(`player/playurl?bvid=${bvid}&cid=${cid}&fnval=4048&qn=80`);
  return videoContext(key, view, { hasAudio: !!play?.dash?.audio?.length, preview: !!play?.is_preview, timelength: play?.timelength });
}

// 轮询期间也短暂记住网络故障，避免同一个视频反复撞上 412。
const verified = new Map<string, NonNullable<Awaited<ReturnType<typeof checkPublicVideo>>> | "unavailable">();
export async function publicVideo(key: string) {
  const cached = verified.get(key);
  if (cached) return cached;
  // unavailable 与明确不可播放（null）必须区分，否则网络故障会变成授权依据。
  const video = await checkPublicVideo(key).catch(() => "unavailable" as const);
  if (video) {
    verified.set(key, video);
    setTimeout(() => verified.delete(key), video === "unavailable" ? 30_000 : 300_000).unref();
  }
  return video;
}
