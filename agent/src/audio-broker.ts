// 音频等待器（按视频 single-flight）：
// 同一视频同一时刻只有一个“上传负责人”会收到 need_audio 并负责上传；
// 其余请求共享同一个 Promise 等待结果，避免重复上传 / 并发写同一音频文件 / 互相误取消。
type Flight = {
  promise: Promise<boolean>;
  finish: (ok: boolean) => void;
  timer: NodeJS.Timeout;
};

const flights = new Map<string, Flight>();

export function waitForAudio(videoId: string, emit: () => void, timeoutMs = 300_000): Promise<boolean> {
  const existing = flights.get(videoId);
  if (existing) return existing.promise; // 已有人在负责：共享同一结果，不再 emit

  let done!: (ok: boolean) => void;
  const promise = new Promise<boolean>((resolve) => {
    done = resolve;
  });
  const flight = { promise } as Flight;
  flight.finish = (ok: boolean) => {
    const cur = flights.get(videoId);
    if (!cur || cur.promise !== promise) return;
    clearTimeout(cur.timer);
    flights.delete(videoId);
    done(ok);
  };
  flight.timer = setTimeout(() => flight.finish(false), timeoutMs);
  flights.set(videoId, flight);

  try {
    emit(); // 只有第一个调用者发 need_audio
  } catch {
    // 连接已断也不能卡住：交给超时收尾
  }
  return promise;
}

// 上传成功：唤醒该视频的等待者
export function resolveAudio(videoId: string): void {
  flights.get(videoId)?.finish(true);
}

// 取音频失败（换页/抓取失败）：让该次等待直接失败
export function rejectAudio(videoId: string): void {
  flights.get(videoId)?.finish(false);
}
