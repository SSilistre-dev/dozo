// Runs before first paint, after theme.js: the named theme and message colour of Settings
// (src/lib/dozo-ui-theme.ts). A theme applies only beside the tone it was chosen with; its test
// holds the names equal to @rakazo/ui-tokens/dozo-themes.
(() => {
  const TONES = {
    sumi: "dark",
    yoru: "dark",
    hoji: "dark",
    washi: "light",
    matcha: "light",
    kasumi: "light",
  };
  const root = document.documentElement;
  try {
    const theme = localStorage.getItem("dozo.uiTheme");
    if (theme && Object.hasOwn(TONES, theme) && TONES[theme] === root.dataset.theme) {
      root.dataset.skin = theme;
    }
    if (localStorage.getItem("dozo.uiBubble") === "neutral") root.dataset.bubble = "neutral";
  } catch {}
})();

// Every page runs the startup code the entry script (src/dozo-entry.ts) loads one part at a time:
// its files download beside the entry script all the same. The names are in a meta tag the build
// adds (server/dozo-shell-preload.ts).
(() => {
  try {
    const names = document.querySelector('meta[name="dozo-entry-preload"]')?.content ?? "";
    for (const href of names.split(" ").filter(Boolean)) {
      const link = document.createElement("link");
      link.rel = "modulepreload";
      link.crossOrigin = "";
      link.href = href;
      document.head.append(link);
    }
  } catch {}
})();

// The sign-in form already loads at boot (src/lib/dozo-boot.ts). Start its downloads alongside
// the entry modules. Vite still applies the styles and the session gate decides what to mount.
// Only pages outside AUTH_MODES (src/lib/dozo-auth-paths.ts) preload the full app.
(() => {
  const path = location.pathname;
  const signIn = /^\/sign-in\/?$/.test(path);
  if (!signIn && /^\/(?:sign-(?:in|up)(?:\/email)?|forgot-password)\/*$/.test(path)) return;
  try {
    if (signIn && navigator.connection?.saveData) return;
    const selector = signIn ? 'meta[name="dozo-signin-preload"]' : 'meta[name="dozo-app-preload"]';
    const names = document.querySelector(selector)?.content ?? "";
    for (const href of names.split(" ").filter(Boolean)) {
      const link = document.createElement("link");
      if (signIn && href.endsWith(".css")) {
        link.rel = "preload";
        link.as = "style";
      } else link.rel = "modulepreload";
      link.crossOrigin = "";
      link.href = href;
      document.head.append(link);
    }
  } catch {}
})();

// On a chat route the boot shell in index.html draws the
// sidebar at the width the app will give it; src/lib/dozo-boot.ts removes the shell. The numbers
// are those of src/lib/bots-sidebar-pref.ts (default, min, max, mini, chat column), which the
// test of this file holds equal.
(() => {
  const path = location.pathname;
  // These app routes have their own screens. They never render the conversation shell.
  if (/^\/app\/(?:artifacts|board|c|calendar|collections|dashboard|mail|x)(?:\/|$)/i.test(path))
    return;
  const chat =
    path === "/app" || path.startsWith("/app/") || (Boolean(window.rakazoDesktop) && path === "/");
  if (!chat) return;
  const root = document.documentElement;
  root.dataset.dozoBoot = "chat";
  // Someone who has signed in here before opens the signed-in app next: its files download beside
  // the entry script. The names are in a meta tag the build adds (server/dozo-shell-preload.ts).
  try {
    if (localStorage.getItem("rakazo.signed-in-before") === "1") {
      const names = document.querySelector('meta[name="dozo-shell-preload"]')?.content ?? "";
      for (const href of names.split(" ").filter(Boolean)) {
        const link = document.createElement("link");
        link.rel = "modulepreload";
        link.crossOrigin = "";
        link.href = href;
        document.head.append(link);
      }
    }
  } catch {}
  const [DEFAULT, MIN, MAX, MINI, CHAT] = [288, 256, 480, 72, 320];
  // Saved per user, and the user is not known yet: only a browser with one saved value is read.
  const saved = (prefix) => {
    const values = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i) ?? "";
        if (key.startsWith(prefix)) values.push(localStorage.getItem(key));
      }
    } catch {}
    return values.length === 1 ? values[0] : null;
  };
  // Nothing saved is the default (Number(null) and Number("") are 0); a saved number is clamped.
  const raw = saved("rakazo:bots-sidebar-width:");
  const stored = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
  const preferred = Number.isFinite(stored) ? stored : DEFAULT;
  const widest = Math.max(MIN, Math.min(MAX, window.innerWidth - CHAT));
  const side =
    saved("rakazo:bots-sidebar-collapsed:") === "1"
      ? MINI
      : Math.max(MIN, Math.min(widest, preferred));
  root.style.setProperty("--dozo-boot-side", `${side}px`);
})();

// The shell goes when the app's code runs (src/lib/dozo-boot.ts), so a load where that code never
// runs would leave it up for good: the entry script failed (a network change drops its chunks, a
// deploy removed them) or it hangs. A failed load reloads once, unless it did so in the last 30
// seconds or the browser is offline; then, as after STALL_MS without the code, the shell says the
// server cannot be reached and offers a retry, as it does when the app finds no language catalog.
// The text is the app's own for that case (SessionUnavailable in src/App.tsx); a test holds it equal
// to the catalogs.
(() => {
  const STALL_MS = 15_000;
  const RELOADED_KEY = "dozo:boot-reload";
  const TEXT = {
    ar: ["يتعذّر الوصول إلى الخادم.", "إعادة المحاولة الآن"],
    de: ["Server nicht erreichbar.", "Jetzt erneut versuchen"],
    en: ["Can't reach the server.", "Retry now"],
    es: ["No se puede alcanzar el servidor.", "Reintentar ahora"],
    fr: ["Impossible d'atteindre le serveur.", "Réessayer maintenant"],
    he: ["אין גישה לשרת.", "לנסות שוב עכשיו"],
    hi: ["सर्वर तक नहीं पहुंचा जा सका।", "अभी पुनः प्रयास करें"],
    id: ["Tidak dapat menjangkau server.", "Coba lagi sekarang"],
    it: ["Impossibile raggiungere il server.", "Riprova ora"],
    ja: ["サーバーに接続できません。", "今すぐ再試行"],
    ko: ["서버에 연결할 수 없습니다.", "지금 다시 시도"],
    nl: ["De server is niet bereikbaar.", "Nu opnieuw proberen"],
    pl: ["Nie można połączyć się z serwerem.", "Ponów teraz"],
    "pt-BR": ["Não é possível acessar o servidor.", "Nova tentativa agora"],
    ru: ["Не удаётся связаться с сервером.", "Повторить попытку сейчас"],
    th: ["เชื่อมต่อเซิร์ฟเวอร์ไม่ได้", "ลองอีกครั้งตอนนี้"],
    tr: ["Sunucuya ulaşılamıyor.", "Şimdi tekrar dene"],
    uk: ["Не вдається зв'язатися із сервером.", "Повторити зараз"],
    vi: ["Không kết nối được máy chủ.", "Thử lại ngay"],
    "zh-CN": ["无法连接服务器。", "立即重试"],
    "zh-TW": ["無法連線伺服器。", "立即重試"],
  };
  // The app's order (src/lib/ui-locale.ts): the saved choice, then the browser's language.
  const text = () => {
    let wanted = "";
    try {
      wanted = localStorage.getItem("rakazo.uiLocale") || "";
    } catch {}
    wanted = wanted || navigator.language || "";
    const lower = wanted.toLowerCase();
    const exact = Object.keys(TEXT).find((key) => key.toLowerCase() === lower);
    if (exact) return TEXT[exact];
    if (lower.startsWith("zh")) return /hant|tw|hk|mo/.test(lower) ? TEXT["zh-TW"] : TEXT["zh-CN"];
    if (lower.startsWith("pt")) return TEXT["pt-BR"];
    return TEXT[lower.split("-")[0]] || TEXT.en;
  };
  const offer = () => {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", offer, { once: true });
      return;
    }
    // The app removes the shell once it runs; a failure it meets later brings the shell back.
    let shell = document.getElementById("dozo-boot");
    if (!shell) {
      shell = document.createElement("div");
      shell.id = "dozo-boot";
      document.body.append(shell);
    }
    if (shell.dataset.state === "unreachable") return;
    const [message, retry] = text();
    const box = document.createElement("section");
    const line = document.createElement("p");
    const button = document.createElement("button");
    line.textContent = message;
    button.type = "button";
    button.textContent = retry;
    button.addEventListener("click", () => location.reload());
    box.append(line, button);
    shell.append(box);
    shell.removeAttribute("aria-hidden");
    shell.dataset.state = "unreachable";
  };
  const failed = () => {
    let last = Number.NaN;
    try {
      last = Number(sessionStorage.getItem(RELOADED_KEY) || 0);
      if (navigator.onLine !== false && !(Date.now() - last < 30_000)) {
        sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
        location.reload();
        return;
      }
    } catch {}
    offer();
  };
  // Only the app's own code counts: a proxy in front of the server may add a script from another
  // site (an analytics beacon) that the page's script-src 'self' blocks, and that is no failure.
  const onError = (event) => {
    const target = event.target;
    if (
      target instanceof HTMLScriptElement &&
      target.type === "module" &&
      target.src.startsWith(`${location.origin}/`)
    ) {
      failed();
    }
  };
  document.addEventListener("error", onError, true);
  const timer = setTimeout(offer, STALL_MS);
  // Called by the app's code: when no language catalog can load (src/lib/dozo-boot-deadline.ts).
  window.dozoBootUnreachable = offer;
  // Called by the app's code as it starts running.
  window.dozoBootStarted = () => {
    clearTimeout(timer);
    document.removeEventListener("error", onError, true);
  };
})();
