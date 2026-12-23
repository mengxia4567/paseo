export const PERSONAL_LOGIN_LOCALES = [
  "en",
  "zh-CN",
  "ja",
  "ko",
  "es",
  "fr",
  "pt-BR",
  "ru",
  "ar",
] as const;

export type PersonalLoginLocale = (typeof PERSONAL_LOGIN_LOCALES)[number];

export interface PersonalLoginMessages {
  title: string;
  heading: string;
  username: string;
  password: string;
  showPassword: string;
  hidePassword: string;
  submit: string;
  invalidCredentials: string;
  remainingAttempts: string;
  tooManyAttempts: string;
  rateLimited: string;
  serviceUnavailable: string;
  networkError: string;
}

export const personalLoginMessages: Record<PersonalLoginLocale, PersonalLoginMessages> = {
  en: {
    title: "Sign in to Paseo",
    heading: "Sign in to Paseo",
    username: "Username",
    password: "Password",
    showPassword: "Show password",
    hidePassword: "Hide password",
    submit: "Sign in",
    invalidCredentials: "Incorrect username or password.",
    remainingAttempts: "Remaining attempts: {count}.",
    tooManyAttempts: "Too many attempts. Try again {retry}.",
    rateLimited: "Too many attempts. Try again later.",
    serviceUnavailable: "Sign-in is temporarily unavailable. Try again later.",
    networkError: "Couldn't connect. Check your connection and try again.",
  },
  "zh-CN": {
    title: "登录 Paseo",
    heading: "登录 Paseo",
    username: "账号",
    password: "密码",
    showPassword: "显示密码",
    hidePassword: "隐藏密码",
    submit: "登录",
    invalidCredentials: "账号或密码不正确。",
    remainingAttempts: "还可尝试 {count} 次。",
    tooManyAttempts: "尝试次数过多，请 {retry}重试。",
    rateLimited: "尝试次数过多，请稍后重试。",
    serviceUnavailable: "暂时无法登录，请稍后重试。",
    networkError: "无法连接，请检查网络后重试。",
  },
  ja: {
    title: "Paseo にサインイン",
    heading: "Paseo にサインイン",
    username: "ユーザー名",
    password: "パスワード",
    showPassword: "パスワードを表示",
    hidePassword: "パスワードを隠す",
    submit: "サインイン",
    invalidCredentials: "ユーザー名またはパスワードが正しくありません。",
    remainingAttempts: "残りの試行回数: {count}",
    tooManyAttempts: "試行回数が多すぎます。{retry}もう一度お試しください。",
    rateLimited: "試行回数が多すぎます。しばらくしてからもう一度お試しください。",
    serviceUnavailable: "現在サインインできません。しばらくしてからもう一度お試しください。",
    networkError: "接続できません。ネットワークを確認してもう一度お試しください。",
  },
  ko: {
    title: "Paseo 로그인",
    heading: "Paseo 로그인",
    username: "사용자 이름",
    password: "비밀번호",
    showPassword: "비밀번호 표시",
    hidePassword: "비밀번호 숨기기",
    submit: "로그인",
    invalidCredentials: "사용자 이름 또는 비밀번호가 올바르지 않습니다.",
    remainingAttempts: "남은 시도 횟수: {count}",
    tooManyAttempts: "시도 횟수가 너무 많습니다. {retry} 다시 시도하세요.",
    rateLimited: "시도 횟수가 너무 많습니다. 나중에 다시 시도하세요.",
    serviceUnavailable: "지금은 로그인할 수 없습니다. 나중에 다시 시도하세요.",
    networkError: "연결할 수 없습니다. 네트워크를 확인하고 다시 시도하세요.",
  },
  es: {
    title: "Iniciar sesión en Paseo",
    heading: "Iniciar sesión en Paseo",
    username: "Usuario",
    password: "Contraseña",
    showPassword: "Mostrar contraseña",
    hidePassword: "Ocultar contraseña",
    submit: "Iniciar sesión",
    invalidCredentials: "El usuario o la contraseña son incorrectos.",
    remainingAttempts: "Intentos restantes: {count}.",
    tooManyAttempts: "Demasiados intentos. Inténtalo de nuevo {retry}.",
    rateLimited: "Demasiados intentos. Inténtalo más tarde.",
    serviceUnavailable:
      "El inicio de sesión no está disponible temporalmente. Inténtalo más tarde.",
    networkError: "No se pudo conectar. Comprueba la conexión e inténtalo de nuevo.",
  },
  fr: {
    title: "Se connecter à Paseo",
    heading: "Se connecter à Paseo",
    username: "Nom d’utilisateur",
    password: "Mot de passe",
    showPassword: "Afficher le mot de passe",
    hidePassword: "Masquer le mot de passe",
    submit: "Se connecter",
    invalidCredentials: "Le nom d’utilisateur ou le mot de passe est incorrect.",
    remainingAttempts: "Tentatives restantes : {count}.",
    tooManyAttempts: "Trop de tentatives. Réessayez {retry}.",
    rateLimited: "Trop de tentatives. Réessayez plus tard.",
    serviceUnavailable: "La connexion est temporairement indisponible. Réessayez plus tard.",
    networkError: "Connexion impossible. Vérifiez votre réseau et réessayez.",
  },
  "pt-BR": {
    title: "Entrar no Paseo",
    heading: "Entrar no Paseo",
    username: "Usuário",
    password: "Senha",
    showPassword: "Mostrar senha",
    hidePassword: "Ocultar senha",
    submit: "Entrar",
    invalidCredentials: "Usuário ou senha incorretos.",
    remainingAttempts: "Tentativas restantes: {count}.",
    tooManyAttempts: "Muitas tentativas. Tente novamente {retry}.",
    rateLimited: "Muitas tentativas. Tente novamente mais tarde.",
    serviceUnavailable: "O login está temporariamente indisponível. Tente novamente mais tarde.",
    networkError: "Não foi possível conectar. Verifique sua conexão e tente novamente.",
  },
  ru: {
    title: "Вход в Paseo",
    heading: "Вход в Paseo",
    username: "Имя пользователя",
    password: "Пароль",
    showPassword: "Показать пароль",
    hidePassword: "Скрыть пароль",
    submit: "Войти",
    invalidCredentials: "Неверное имя пользователя или пароль.",
    remainingAttempts: "Осталось попыток: {count}.",
    tooManyAttempts: "Слишком много попыток. Повторите попытку {retry}.",
    rateLimited: "Слишком много попыток. Повторите попытку позже.",
    serviceUnavailable: "Вход временно недоступен. Повторите попытку позже.",
    networkError: "Не удалось подключиться. Проверьте подключение и повторите попытку.",
  },
  ar: {
    title: "تسجيل الدخول إلى Paseo",
    heading: "تسجيل الدخول إلى Paseo",
    username: "اسم المستخدم",
    password: "كلمة المرور",
    showPassword: "إظهار كلمة المرور",
    hidePassword: "إخفاء كلمة المرور",
    submit: "تسجيل الدخول",
    invalidCredentials: "اسم المستخدم أو كلمة المرور غير صحيحة.",
    remainingAttempts: "المحاولات المتبقية: {count}.",
    tooManyAttempts: "محاولات كثيرة جدًا. حاول مرة أخرى {retry}.",
    rateLimited: "محاولات كثيرة جدًا. حاول مرة أخرى لاحقًا.",
    serviceUnavailable: "تسجيل الدخول غير متاح مؤقتًا. حاول مرة أخرى لاحقًا.",
    networkError: "تعذّر الاتصال. تحقق من اتصالك وحاول مرة أخرى.",
  },
};

const embeddedMessages = JSON.stringify(personalLoginMessages).replace(/</g, "\\u003c");

// Kept independent of the app bundle: no business routes or assets load before login.
export const personalLoginPage = `<!doctype html>
<html lang="en" dir="ltr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Paseo</title><link rel="stylesheet" href="/api/personal-access/login.css">
<script src="/api/personal-access/login.js" defer></script></head>
<body><main><form id="login">
<p>Paseo</p><h1 data-login-text="heading">Sign in to Paseo</h1>
<label for="username" data-login-text="username">Username</label><input id="username" autocomplete="username" required maxlength="128">
<label for="password" data-login-text="password">Password</label><div class="password">
<input id="password" type="password" autocomplete="current-password" required maxlength="128" aria-describedby="status">
<button id="reveal" type="button" aria-label="Show password" title="Show password" aria-pressed="false">
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></svg>
</button></div><button id="submit" type="submit" data-login-text="submit">Sign in</button>
<div id="status" role="status"></div></form></main></body></html>`;

export const personalLoginCss = `
:root{color-scheme:dark;font:15px/1.55 system-ui,sans-serif;background:#161c1a;color:#e7ebe9}
*{box-sizing:border-box}body{margin:0}main{min-height:100dvh;display:grid;place-items:center;padding:24px 18px}
form{width:min(100%,330px)}p{color:#afc8bb;margin:0}h1{font-size:26px;margin:8px 0 24px}
label{display:block;margin:0 0 6px}input,button{font:inherit;border-radius:6px;min-height:46px}
input{width:100%;border:1px solid #495650;background:#101614;color:#f2f6f4;padding:10px 12px;font-size:16px;margin-bottom:15px;text-align:start}
button{cursor:pointer}button:disabled{cursor:wait}#submit{width:100%;color:#11221a;background:#8bdec0;border:0;font-weight:700}
:focus-visible{outline:2px solid #8bdec0;outline-offset:3px}.password{position:relative}.password input{padding-inline-end:54px}
#reveal{background:transparent;border:0;color:#bbc8c1;position:absolute;inset-inline-end:2px;top:0;width:44px}
#reveal svg{width:20px;vertical-align:middle}#status{min-height:44px;margin-top:10px;color:#ffc0b4}
html[dir="rtl"] #reveal svg{transform:scaleX(-1)}
`;

export const personalLoginScript = `
const MESSAGES = ${embeddedMessages};
const SUPPORTED = Object.keys(MESSAGES);
const form = document.getElementById("login");
const username = document.getElementById("username");
const password = document.getElementById("password");
const status = document.getElementById("status");
const submit = document.getElementById("submit");
const reveal = document.getElementById("reveal");

function normalizeLocale(tag) {
  const value = String(tag || "").toLowerCase();
  if (value === "zh" || value.startsWith("zh-")) return "zh-CN";
  if (value === "pt" || value.startsWith("pt-")) return "pt-BR";
  for (const locale of SUPPORTED) {
    if (locale === "zh-CN" || locale === "pt-BR" || locale === "en") continue;
    if (value === locale || value.startsWith(locale + "-")) return locale;
  }
  if (value === "en" || value.startsWith("en-")) return "en";
  return null;
}

function chooseLocale() {
  const candidates =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language];
  for (const candidate of candidates) {
    const locale = normalizeLocale(candidate);
    if (locale) return locale;
  }
  return "en";
}

const locale = chooseLocale();
const messages = MESSAGES[locale] || MESSAGES.en;
document.documentElement.lang = locale;
document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
document.title = messages.title;
for (const node of document.querySelectorAll("[data-login-text]")) {
  const key = node.getAttribute("data-login-text");
  if (key && messages[key]) node.textContent = messages[key];
}

function formatTemplate(template, values) {
  return template.replace(/\\{(\\w+)\\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}

function retryDuration(seconds) {
  try {
    const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    if (seconds < 60) return formatter.format(Math.max(1, Math.round(seconds)), "second");
    return formatter.format(Math.max(1, Math.ceil(seconds / 60)), "minute");
  } catch {
    return Math.ceil(seconds) + "s";
  }
}

let passwordVisible = false;
function syncReveal() {
  const label = passwordVisible ? messages.hidePassword : messages.showPassword;
  reveal.title = label;
  reveal.setAttribute("aria-label", label);
  reveal.setAttribute("aria-pressed", String(passwordVisible));
}
syncReveal();
reveal.addEventListener("click", () => {
  passwordVisible = !passwordVisible;
  password.type = passwordVisible ? "text" : "password";
  syncReveal();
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
    if (response.status === 429) {
      const retry = Number(response.headers.get("Retry-After"));
      status.textContent =
        Number.isFinite(retry) && retry > 0
          ? formatTemplate(messages.tooManyAttempts, { retry: retryDuration(retry) })
          : messages.rateLimited;
    } else if (response.status === 401) {
      const body = await response.json().catch(() => null);
      const remaining = body && Number.isInteger(body.remaining) ? body.remaining : null;
      status.textContent =
        messages.invalidCredentials +
        (remaining === null
          ? ""
          : " " + formatTemplate(messages.remainingAttempts, { count: remaining }));
    } else {
      status.textContent = messages.serviceUnavailable;
    }
  } catch {
    status.textContent = messages.networkError;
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
