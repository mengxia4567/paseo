// Kept independent of the app bundle: no business routes or assets load before login.
export const personalLoginPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Paseo</title><link rel="stylesheet" href="/api/personal-access/login.css">
<script src="/api/personal-access/login.js" defer></script></head>
<body><main><form id="login">
<p>Paseo</p><h1>登录 Paseo</h1>
<label for="username">账号</label><input id="username" autocomplete="username" required maxlength="128">
<label for="password">密码</label><div class="password">
<input id="password" type="password" autocomplete="current-password" required maxlength="128">
<button id="reveal" type="button" aria-label="显示密码" title="显示密码" aria-pressed="false">
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></svg>
</button></div><button id="submit" type="submit">登录</button>
<div id="status" role="status"></div></form></main></body></html>`;

export const personalLoginCss = `
:root{color-scheme:dark;font:15px/1.55 system-ui,sans-serif;background:#161c1a;color:#e7ebe9}
*{box-sizing:border-box}body{margin:0}main{min-height:100dvh;display:grid;place-items:center;padding:24px 18px}
form{width:min(100%,330px)}p{color:#afc8bb;margin:0}h1{font-size:26px;margin:8px 0 24px}
label{display:block;margin:0 0 6px}input,button{font:inherit;border-radius:6px;min-height:46px}
input{width:100%;border:1px solid #495650;background:#101614;color:#f2f6f4;padding:10px 12px;font-size:16px;margin-bottom:15px}
button{cursor:pointer}button:disabled{cursor:wait}#submit{width:100%;color:#11221a;background:#8bdec0;border:0;font-weight:700}
:focus-visible{outline:2px solid #8bdec0;outline-offset:3px}.password{position:relative}.password input{padding-inline-end:54px}
#reveal{background:transparent;border:0;color:#bbc8c1;position:absolute;inset-inline-end:2px;top:0;width:44px}
#reveal svg{width:20px;vertical-align:middle}#status{min-height:44px;margin-top:10px;color:#ffc0b4}
`;

export const personalLoginScript = `
const form = document.getElementById("login");
const username = document.getElementById("username");
const password = document.getElementById("password");
const status = document.getElementById("status");
const submit = document.getElementById("submit");
const reveal = document.getElementById("reveal");
reveal.addEventListener("click", () => {
  const show = password.type === "password";
  password.type = show ? "text" : "password";
  reveal.setAttribute("aria-pressed", String(show));
  reveal.title = show ? "隐藏密码" : "显示密码";
  reveal.setAttribute("aria-label", reveal.title);
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  status.textContent = "";
  try {
    const response = await fetch("/api/personal-access/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username.value, password: password.value }),
      redirect: "error",
    });
    password.value = "";
    if (response.ok) { location.reload(); return; }
    const retry = Number(response.headers.get("Retry-After"));
    if (response.status === 429 && retry > 0) {
      status.textContent = retry < 60
        ? "请求过于频繁，请在 " + retry + " 秒后重试。"
        : "尝试次数过多，请在约 " + Math.ceil(retry / 60) + " 分钟后重试。";
    } else if (response.status === 401) {
      const { remaining } = await response.json();
      status.textContent = "账号或密码不正确。" + (Number.isInteger(remaining) ? " 还可尝试 " + remaining + " 次。" : "");
    } else {
      status.textContent = "暂时无法登录，请稍后重试。";
    }
  } catch {
    status.textContent = "无法连接，请重试。";
  } finally {
    submit.disabled = false;
  }
});
`;

export const personalSessionScript = `
(() => {
  let checking = false;
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("paseo-web-session") : null;
  async function checkSession(restoring = false) {
    if (checking && !restoring) return;
    checking = true;
    if (restoring) document.documentElement.style.visibility = "hidden";
    try {
      const response = await fetch("/api/personal-access/session", {
        credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (response.status !== 204) {
        document.documentElement.style.visibility = "hidden";
        location.reload();
      } else if (restoring) {
        document.documentElement.style.visibility = "";
      }
    } catch {
      if (restoring) location.reload();
    } finally {
      checking = false;
    }
  }
  channel?.addEventListener("message", () => void checkSession(true));
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) document.documentElement.style.visibility = "hidden";
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void checkSession(true);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void checkSession();
  });
  setInterval(checkSession, 5000);
})();
`;
