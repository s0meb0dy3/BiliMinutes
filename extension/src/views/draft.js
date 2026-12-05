// 草稿页：只展示当前视频和一个 Minutes 入口。

export function createDraftView({ bodyEl, onStart }) {
  let video = null;
  let busy = false;

  function render() {
    bodyEl.replaceChildren();
    const root = document.createElement("section");
    root.className = "draft";

    if (!video) {
      const empty = document.createElement("div");
      empty.className = "draft-empty";
      empty.innerHTML = `
        <span class="draft-empty-icon">▶</span>
        <h2>打开一个 B 站视频</h2>
        <p>侧栏会自动识别当前视频，然后可以生成 Minutes。</p>
      `;
      root.append(empty);
      bodyEl.append(root);
      return;
    }

    const card = document.createElement("article");
    card.className = "draft-card";

    const kicker = document.createElement("span");
    kicker.className = "draft-kicker";
    kicker.innerHTML = '<i></i>当前视频';

    const title = document.createElement("h2");
    title.className = "draft-title";
    title.textContent = video.title || "当前视频";

    const meta = document.createElement("p");
    meta.className = "draft-meta";
    meta.textContent = [video.owner, "B 站视频"].filter(Boolean).join(" · ");

    const features = document.createElement("div");
    features.className = "draft-features";
    features.innerHTML = `
      <div class="draft-feature"><b>逐字稿</b><span>自动分段，标出说话人</span></div>
      <div class="draft-feature"><b>总结</b><span>提炼关键观点和细节</span></div>
      <div class="draft-feature"><b>对话</b><span>基于这个视频继续提问</span></div>
    `;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "draft-cta";
    button.disabled = busy;
    button.textContent = busy ? "正在打开…" : "Minutes it!";
    button.onclick = () => onStart?.();

    const tip = document.createElement("p");
    tip.className = "draft-tip";
    tip.textContent = "生成逐字稿、总结和说话人，过程中可以先聊天";

    card.append(kicker, title, meta, features, button, tip);
    root.append(card);
    bodyEl.append(root);
  }

  function setVideo(next) {
    video = next ?? null;
    render();
  }

  function setBusy(next) {
    busy = Boolean(next);
    render();
  }

  function reset() {
    video = null;
    busy = false;
    bodyEl.replaceChildren();
  }

  return { setVideo, setBusy, reset };
}
