import { randomUUID } from "node:crypto";

export type FaceRange = { startMs: number; endMs: number; batch: number };

export interface InspectFacesResult {
  status: "ok" | "unavailable";
  reason?: string;
  frames?: Array<{
    timeMs: number;
    image: string;
    preview?: string;
    faces: Array<{ candidateId: string; avatar: string }>;
  }>;
}

export type Client = {
  userId: string;
  videoId: string;
  videoKey: string;
  send: (event: unknown) => void;
  analysis: boolean;
};
type Kind = "need_audio" | "capture_faces" | "capture_video";
type Pending = {
  client: Client;
  kind: Kind;
  claimed: boolean;
  upload?: AbortController;
  timer: ReturnType<typeof setTimeout>;
  finish: (result: InspectFacesResult) => void;
};
const clients = new Set<Client>();
const pending = new Map<string, Pending>();

function mediaTimeout(kind: Kind, finish: Pending['finish']) {
  return setTimeout(() => finish({ status: "unavailable", reason: "timeout" }), kind === "need_audio" ? 300_000 : 30_000);
}

// 共享分析可以换连接；私人问答只向发起这轮对话的连接请求画面。
export function connectMedia(client: Client) {
  clients.add(client);
  return () => {
    clients.delete(client);
    for (const request of pending.values()) {
      if (request.client === client) request.finish({ status: "unavailable", reason: "closed" });
    }
  };
}

// 领取只锁定回调；必须等到音频完整写入才能解除断开和超时监听。
export function claimRequest(requestId: string, userId: string, videoId: string, kind: Kind) {
  const request = pending.get(requestId);
  if (!request || request.claimed || request.client.userId !== userId || request.client.videoId !== videoId || request.kind !== kind) return;
  request.claimed = true;
  return request.finish;
}

export function claimUpload(requestId: string, userId: string, videoId: string) {
  const finish = claimRequest(requestId, userId, videoId, "need_audio");
  if (!finish) return;
  const request = pending.get(requestId)!;
  const upload = new AbortController();
  request.upload = upload;
  clearTimeout(request.timer);
  request.timer = mediaTimeout(request.kind, finish);
  return {
    signal: upload.signal,
    finish,
    // 写盘完成后由数据库事务接管，不能在提交途中再派给另一个客户端。
    beginCommit() {
      upload.signal.throwIfAborted();
      clearTimeout(request.timer);
      pending.delete(requestId);
    },
  };
}

async function requestMedia(videoId: string, kind: Kind, range?: FaceRange | { times: number[] }, owner?: Client): Promise<InspectFacesResult> {
  const tried = new Set<Client>();
  while (true) {
    const client = [...clients].find(item => item.videoId === videoId && !tried.has(item) &&
      (kind === "capture_video" ? item === owner : item.analysis || kind === "need_audio"));
    if (!client) return { status: "unavailable" as const, reason: "没有可用的视频页面" };
    tried.add(client);
    const result = await new Promise<InspectFacesResult>(resolve => {
      const requestId = randomUUID();
      const finish = (value: InspectFacesResult) => {
        clearTimeout(request.timer);
        pending.delete(requestId);
        if (value.status === "unavailable") request.upload?.abort();
        resolve(value);
      };
      const timer = mediaTimeout(kind, finish);
      const request: Pending = { client, kind, finish, timer, claimed: false };
      pending.set(requestId, request);
      client.send({ type: kind, requestId, videoId, videoKey: client.videoKey, ...range });
    });
    if (owner || result.status === "ok" || (kind !== "need_audio" && result.reason === "timeout")) return result;
    // 首位用户离开或取不到媒体时，换一个仍在线的客户端重试。
  }
}

export async function requestAudio(videoId: string) {
  return (await requestMedia(videoId, "need_audio")).status === "ok";
}

export function requestFaces(videoId: string, range: FaceRange) {
  return requestMedia(videoId, "capture_faces", range);
}

export function requestVideo(owner: Client, times: number[]) {
  return requestMedia(owner.videoId, "capture_video", { times }, owner);
}
