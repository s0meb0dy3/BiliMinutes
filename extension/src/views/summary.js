// 总结页：显示共享总结；失败或旧会话未生成时提供重试入口。

export function createSummaryView({ bodyEl, actionsEl, onRetry }) {
  let video = null;
  let data = null;
  let running = false;
  let renderedKey = "";

  function reset() {
    video = null;
    data = null;
    running = false;
    renderedKey = "";
    bodyEl.replaceChildren();
    actionsEl.replaceChildren();
  }

  function renderActions(status) {
    actionsEl.replaceChildren();
    if (!video || !data || status === "ready") return;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "tb-btn primary";
    if (status === "running") {
      button.textContent = "生成中…";
      button.disabled = true;
    } else {
      button.textContent = status === "failed" ? "重试生成" : "继续生成";
      button.onclick = () => onRetry?.(video);
    }
    actionsEl.append(button);
  }

  function render() {
    if (!video) {
      reset();
      return;
    }

    const status = running
      ? "running"
      : data?.status === "failed" || data?.analysisStatus === "failed"
        ? "failed"
        : data?.analysisStatus ?? "";
    const key = JSON.stringify({
      videoId: video.videoId,
      status,
      error: data?.error,
      summary: data?.summary,
      title: video.videoTitle,
    });
    if (key === renderedKey) return;
    renderedKey = key;

    bodyEl.replaceChildren();
    const root = document.createElement("div");
    root.className = "reader summary";

    const head = document.createElement("header");
    head.className = "reader-head";
    head.innerHTML = `
      <span class="reader-eyebrow">Bili Minutes</span>
      <h2 class="reader-title">视频总结</h2>
      <p class="reader-sub"></p>
    `;
    head.querySelector(".reader-sub").textContent = video.videoTitle || "";

    if (!data) {
      const empty = document.createElement("div");
      empty.className = "right-empty";
      empty.textContent = "读取中…";
      root.append(head, empty);
    } else if (status === "failed") {
      const error = document.createElement("div");
      error.className = "summary-error";
      error.textContent = data.error || "上次生成失败，可以重试。";
      root.append(head, error);
    } else if (data.summary) {
      const text = document.createElement("p");
      text.className = "reader-text";
      text.textContent = data.summary;
      root.append(head, text);
    } else {
      const empty = document.createElement("div");
      empty.className = "right-empty";
      empty.textContent = status === "running" ? "总结生成中…" : "这个视频还没有总结";
      root.append(head, empty);
    }

    bodyEl.append(root);
    renderActions(status);
  }

  function setVideo(next) {
    if (video?.videoId === next?.videoId) return;
    video = next;
    data = null;
    running = false;
    renderedKey = "";
    render();
  }

  function update(nextVideo, nextData, isRunning) {
    if (video?.videoId !== nextVideo?.videoId) {
      video = nextVideo;
      renderedKey = "";
    }
    data = nextData;
    running = Boolean(isRunning);
    render();
  }

  return { reset, setVideo, update };
}
