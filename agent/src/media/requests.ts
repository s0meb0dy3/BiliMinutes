import { randomUUID } from "node:crypto";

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
  finish: (result: InspectFacesResult) => void;
};
const clients = new Set<Client>();
const pending = new Map<string, Pending>();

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

// 先核对归属，再一次性领取回调；上传期间不接受重复上传或取消。
export function claimRequest(requestId: string, userId: string, videoId: string, kind: Kind) {
  const request = pending.get(requestId);
  if (!request || request.client.userId !== userId || request.client.videoId !== videoId || request.kind !== kind) return;
  pending.delete(requestId);
  return request.finish;
}

async function requestMedia(videoId: string, kind: Kind, range?: { startMs: number; endMs: number } | { times: number[] }, owner?: Client): Promise<InspectFacesResult> {
  const tried = new Set<Client>();
  while (true) {
    const client = [...clients].find(item => item.videoId === videoId && !tried.has(item) &&
      (kind === "capture_video" ? item === owner : item.analysis || kind === "need_audio"));
    if (!client) return { status: "unavailable" as const, reason: "没有可用的视频页面" };
    tried.add(client);
    const result = await new Promise<InspectFacesResult>(resolve => {
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        if (pending.delete(requestId)) resolve({ status: "unavailable", reason: "timeout" });
      }, kind === "need_audio" ? 300_000 : 30_000);
      const finish = (value: InspectFacesResult) => {
        clearTimeout(timer);
        pending.delete(requestId);
        resolve(value);
      };
      pending.set(requestId, { client, kind, finish });
      client.send({ type: kind, requestId, videoId, videoKey: client.videoKey, ...range });
    });
    if (owner || result.status === "ok" || result.reason === "timeout") return result;
    // 首位用户离开或取不到媒体时，换一个仍在线的客户端重试。
  }
}

export async function requestAudio(videoId: string) {
  return (await requestMedia(videoId, "need_audio")).status === "ok";
}

export function requestFaces(videoId: string, range: { startMs: number; endMs: number }) {
  return requestMedia(videoId, "capture_faces", range);
}

export function requestVideo(owner: Client, times: number[]) {
  return requestMedia(owner.videoId, "capture_video", { times }, owner);
}
