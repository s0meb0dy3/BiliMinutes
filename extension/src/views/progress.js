// 视频处理进度：用 /videos/:id 的状态推导三个阶段，不暴露 Agent 内部轨迹。

const STEPS = ["获取音频", "转写", "总结与说话人"];

export function createProgressView({ bodyEl, onRetry }) {
  let key = "";

  // 0=当前，1=完成，2=等待
  function stageStates(video) {
    if (!video) return [0, 2, 2];
    if (video.status === "awaiting_audio") return [0, 2, 2];
    if (!video.hasTranscript) return [1, 0, 2];
    if (video.summary || video.analysisStatus === "ready") return [1, 1, 1];
    return [1, 1, 0];
  }

  function render(video) {
    if (!video || !isWorking(video)) {
      key = "";
      bodyEl.hidden = true;
      return;
    }

    const failed = video?.status === "failed" || video?.analysisStatus === "failed";
    const states = stageStates(video);
    const nextKey = `${failed}:${states.join("")}:${video.error ?? ""}`;
    if (nextKey === key) return;
    key = nextKey;

    bodyEl.replaceChildren();
    bodyEl.hidden = false;
    bodyEl.className = "job-progress" + (failed ? " error" : "");

    const head = document.createElement("div");
    head.className = "job-head";
    const title = document.createElement("span");
    title.className = "job-title";
    title.textContent = failed ? "视频处理失败" : "正在准备这个视频";
    head.append(title);

    if (failed) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "job-retry";
      button.textContent = "重试";
      button.onclick = () => onRetry?.();
      head.append(button);
    } else {
      const hint = document.createElement("span");
      hint.className = "job-hint";
      hint.textContent = "也可以继续聊天";
      head.append(hint);
    }
    bodyEl.append(head);

    const steps = document.createElement("div");
    steps.className = "job-steps";
    STEPS.forEach((label, index) => {
      const item = document.createElement("span");
      const state = states[index];
      item.className = "job-step" + (state === 1 ? " done" : state === 0 ? " now" : "");

      const dot = document.createElement("i");
      dot.className = "job-dot";
      dot.textContent = state === 1 ? "✓" : String(index + 1);
      const text = document.createElement("span");
      text.textContent = label;
      item.append(dot, text);
      steps.append(item);
    });
    bodyEl.append(steps);

    if (failed && video?.error) {
      const error = document.createElement("p");
      error.className = "job-error";
      error.textContent = video.error;
      bodyEl.append(error);
    }
  }

  function isWorking(video) {
    return video.status === "failed"
      || video.analysisStatus === "failed"
      || video.analysisStatus === "running";
  }

  function reset() {
    key = "";
    bodyEl.hidden = true;
    bodyEl.replaceChildren();
  }

  return { render, reset };
}
