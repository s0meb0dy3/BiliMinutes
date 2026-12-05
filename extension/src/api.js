// API 封装：基址、token 存取、统一请求（自动带 token；带 token 的 401 视为登录失效）。
// 默认走生产环境；手动打开 sidepanel 并带 local=1 参数时仍可连接本机后端。
const localDev = new URLSearchParams(location.search).get("local") === "1";
export const API_BASE = localDev ? "http://127.0.0.1:3100" : "https://minutes.peteryao.cn/api";

const TOKEN_KEY = "vt_token";

export async function getToken() {
  const v = await chrome.storage.local.get(TOKEN_KEY);
  return v[TOKEN_KEY] ?? null;
}
export async function setToken(token) {
  await chrome.storage.local.set({ [TOKEN_KEY]: token });
}
export async function clearToken() {
  await chrome.storage.local.remove(TOKEN_KEY);
}

export class Unauthorized extends Error {}

function notifyUnauthorized() {
  window.dispatchEvent(new CustomEvent("vt:unauthorized"));
}

// 聊天和分析共用流格式，但各自消费不同的事件。
export async function* readEvents(res) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of res.body) {
    buffer += decoder.decode(bytes, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (frame.startsWith("data:")) yield JSON.parse(frame.slice(5));
    }
  }
}

// 返回原始 Response，调用方自己决定怎么读。
export async function apiFetch(path, { method = "GET", body, signal } = {}) {
  const token = await getToken();
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    signal,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  // 只有“已登录还 401”才当作登录失效（登录接口本身 401 是密码错）
  if (res.status === 401 && token) {
    await clearToken();
    notifyUnauthorized();
    throw new Unauthorized("登录已失效，请重新登录");
  }
  return res;
}

// 常用：拿 JSON；非 2xx 抛错（带后端错误信息）。
export async function apiJson(path, opts) {
  const res = await apiFetch(path, opts);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message ?? `请求失败（HTTP ${res.status}）`);
  return data;
}

// 上传二进制（音频）：直接 send Blob，不走 JSON。
export async function apiUpload(path, blob, contentType) {
  const token = await getToken();
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    body: blob,
    headers: { "Content-Type": contentType, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (res.status === 401 && token) {
    await clearToken();
    notifyUnauthorized();
    throw new Unauthorized("登录已失效，请重新登录");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message ?? `上传失败（HTTP ${res.status}）`);
  return data;
}
