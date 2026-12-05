// 登录 / 注册表单逻辑。
import { apiFetch, setToken } from "../api.js";

export function setupAuth({ onSuccess }) {
  const title = document.querySelector("#auth-title");
  const sub = document.querySelector(".auth-sub");
  const form = document.querySelector("#auth-form");
  const emailEl = document.querySelector("#email");
  const passwordEl = document.querySelector("#password");
  const submit = document.querySelector("#auth-submit");
  const switchBtn = document.querySelector("#auth-switch");
  const errorEl = document.querySelector("#auth-error");

  let mode = "login"; // "login" | "register"

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  function renderMode() {
    const isLogin = mode === "login";
    title.textContent = isLogin ? "登录" : "注册";
    submit.textContent = isLogin ? "登录" : "注册";
    switchBtn.textContent = isLogin ? "还没有账号？去注册" : "已有账号？去登录";
    passwordEl.autocomplete = isLogin ? "current-password" : "new-password";
    showError("");
  }

  switchBtn.onclick = () => {
    mode = mode === "login" ? "register" : "login";
    renderMode();
  };

  form.onsubmit = async (event) => {
    event.preventDefault();
    showError("");

    const email = emailEl.value.trim();
    const password = passwordEl.value;
    if (!email || !password) return showError("请填写邮箱和密码");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showError("邮箱格式不正确");
    if (mode === "register" && password.length < 8) return showError("密码至少 8 位");

    submit.disabled = true;
    const label = submit.textContent;
    submit.textContent = "请稍候…";
    try {
      const path = mode === "login" ? "/auth/login" : "/auth/register";
      const res = await apiFetch(path, { method: "POST", body: { email, password } });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        showError(data?.error?.message ?? `请求失败（HTTP ${res.status}）`);
        return;
      }
      await setToken(data.token);
      await onSuccess();
    } catch (err) {
      showError(err.message ?? "网络错误，请确认本地服务已启动");
    } finally {
      submit.disabled = false;
      submit.textContent = label;
    }
  };

  renderMode();

  return {
    // 退出或登录失效时回到干净的登录页，不保留密码。
    reset() {
      mode = "login";
      passwordEl.value = "";
      showError("");
      renderMode();
      emailEl.focus();
    },
  };
}
