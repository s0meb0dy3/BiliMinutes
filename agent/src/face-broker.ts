// 采帧等待器：inspect_faces 需要扩展在页面里截帧、检测人脸后回传。
// 服务端发 capture_faces（带 requestId），扩展 POST /videos/:id/faces 后按 requestId 唤醒对应的等待。
// 每个 requestId 只对应一次采帧，超时返回 unavailable。

// 扩展回传的一张采样帧
export interface CapturedFace {
  candidateId: string;   // 全局连续编号（c1、c2…），扩展画在图上
  box: number[];         // 归一化框 [x, y, w, h]
  score: number;
  avatar: string;        // 128×128 头像 jpeg（base64，无前缀）
}
export interface CapturedFrame {
  timeMs: number;
  image: string;         // 带框整图 jpeg（base64，无前缀）
  faces: CapturedFace[];
}
export interface InspectFacesResult {
  status: "ok" | "unavailable";
  reason?: string;
  frames?: CapturedFrame[];
}

type Entry = { resolve: (value: InspectFacesResult) => void };

const pending = new Map<string, Entry>();

// 发起一次采帧等待：emit 负责把 capture_faces 事件推给扩展
export function waitForFaces(
  requestId: string,
  emit: () => void,
  timeoutMs = 30_000,
): Promise<InspectFacesResult> {
  return new Promise<InspectFacesResult>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      resolve({ status: "unavailable", reason: "timeout" });
    }, timeoutMs);
    pending.set(requestId, {
      resolve: (value) => {
        clearTimeout(timer);
        pending.delete(requestId);
        resolve(value);
      },
    });
    try {
      emit();
    } catch {
      pending.get(requestId)?.resolve({ status: "unavailable", reason: "closed" });
    }
  });
}

// 扩展回传结果：唤醒等待者
export function resolveFaces(requestId: string, result: InspectFacesResult): void {
  pending.get(requestId)?.resolve(result);
}
