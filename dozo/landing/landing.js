/* The home page's script (loaded with defer); the theme is theme.js. Every word it shows comes from
   the page (text and data-* attributes), so each language's page carries its own. Without it the
   page is complete: the first frame of every scene, with the bots drawn from the page's symbols.
   With reduced motion nothing moves and outcomes swap at once; it follows a live change. */
const root = document.documentElement;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, m) => Math.max(-m, Math.min(m, v));
const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
let reduce = motionQuery.matches;
let paused = false;

function announce(text) {
  const s = $("#announce");
  s.textContent = "";
  requestAnimationFrame(() => (s.textContent = text));
}

// The seal lands (1.15 to 1, a little ink spreads); the red it leaves means a person said yes.
const SEAL = '<span class="hanko" aria-hidden="true"><span lang="ja">承認</span></span>';
function stamp(el) {
  el.classList.remove("stamp");
  void el.offsetWidth;
  el.classList.add("stamp");
}

/* ---------- download: the build for this system ----------
   iPhone and iPad (an iPad reports itself as a Mac with touch) get the App Store; other phones and
   tablets get "Send to my computer"; a desktop gets its own build by the fixed release asset names
   in the hero's links. An unknown system and no script keep the latest release page. */
function device() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1))
    return "ios";
  if (/Android|Mobile/.test(ua) || navigator.maxTouchPoints > 1) return "phone";
  if (/Windows/.test(ua)) return "win";
  if (/Macintosh/.test(ua)) return "mac";
  if (/Linux.*x86_64/.test(ua)) return "linux";
  return "";
}
async function sendToComputer(a, label) {
  const url = location.origin + location.pathname;
  if (navigator.share) {
    try {
      await navigator.share({ url });
    } catch (err) {
      if (err.name !== "AbortError") throw err;
    }
    return;
  }
  await navigator.clipboard.writeText(url);
  const before = label.textContent;
  label.textContent = a.dataset.copied;
  announce(a.dataset.copied);
  setTimeout(() => (label.textContent = before), 2000);
}
function setupDownloads() {
  const os = device();
  const build = $(`#get [data-os="${os}"]`);
  for (const a of $$("[data-dl]")) {
    const label = $(".dlt", a);
    if (os === "phone") {
      label.textContent = a.dataset.phone;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        sendToComputer(a, label);
      });
    } else if (build) {
      label.textContent = a.dataset[os];
      a.href = build.href;
      if (os === "ios" && a.closest(".hero")) a.classList.add("store");
    }
  }
}

/* ---------- the logo: its eyes follow the pointer on hover; one glance after load ---------- */
function setupLogo() {
  for (const l of $$(".lock")) {
    const eyes = $(".eyes", l);
    l.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      const r = eyes.getBoundingClientRect();
      l.style.setProperty(
        "--ex",
        `${(clamp((e.clientX - r.left - r.width / 2) / 60, 1) * 3).toFixed(2)}px`,
      );
      l.style.setProperty(
        "--ey",
        `${(clamp((e.clientY - r.top - r.height / 2) / 40, 1) * 2).toFixed(2)}px`,
      );
    });
    l.addEventListener("pointerleave", () => {
      l.style.removeProperty("--ex");
      l.style.removeProperty("--ey");
    });
  }
  if (reduce) return;
  const logo = $(".top .lock");
  setTimeout(() => logo.classList.add("play"), 1400);
  setTimeout(() => logo.classList.remove("play"), 2400);
}

/* ---------- the characters: eyes follow the pointer, look at what needs you, blink ---------- */
const LIM = {
  sora: [3.2, 2.4],
  kumo: [3.2, 2],
  hana: [3.2, 2.4],
  taro: [2.8, 2.4],
  yuki: [3.4, 2.6],
  mochi: [3.4, 2],
};
const ASLEEP = 0.3;
let bots = [];
// What the loop keeps for each pair of eyes; el is what they look out from.
const eyeState = (el, eyes, lim, asleep) => ({
  el,
  eyes,
  lim,
  asleep,
  open: asleep ? ASLEEP : 1,
  x: 0,
  y: 0,
  look: null,
  blinkAt: -1e9,
  next: performance.now() + rnd(2500, 6000),
  str: "",
});
function makeBot(el) {
  const name = el.dataset.bot;
  const svg = $("svg", el);
  const sym = document.getElementById(`a-${name}`);
  if (!svg || !sym) return null;
  // The symbol's own copy, so each bot's eyes can move on their own.
  svg.replaceChildren(...[...sym.children].map((c) => c.cloneNode(true)));
  const asleep = el.dataset.state === "asleep";
  el.addEventListener("animationend", (e) => {
    if (e.target === svg) el.classList.remove("hop");
  });
  return eyeState(el, $(".eyes", svg), LIM[name], asleep);
}
const makeBots = (els) => els.map(makeBot).filter(Boolean);
// The dragon's awake head looks and blinks as a bot does. Its head is mirrored, so x is reversed; a
// head the screen does not show measures 0 wide and is skipped.
function setupBots() {
  const dragon = $$(".deye .eyes").map((e) => eyeState(e, e, [-3.2, 2.4], false));
  bots = makeBots($$(".bot")).concat(dragon);
}
const botsOf = (sel) => bots.filter((b) => b.el.matches(sel));
function hop(sel) {
  if (reduce) return;
  for (const b of botsOf(sel)) {
    b.el.classList.remove("hop");
    void b.el.offsetWidth;
    b.el.classList.add("hop");
  }
}
function restEyes() {
  for (const b of bots) {
    b.x = b.y = 0;
    b.open = b.asleep ? ASLEEP : 1;
    b.eyes.style.transform = b.asleep ? `scaleY(${ASLEEP})` : "";
    b.str = "";
  }
}

let px = null;
let py = null;
let moved = performance.now();
let touch = false;
let glanced = false;
let glanceEnd = 0;
addEventListener(
  "pointermove",
  (e) => {
    if (e.pointerType === "touch") return;
    px = e.clientX;
    py = e.clientY;
    moved = performance.now();
    glanced = false;
    touch = false;
  },
  { passive: true },
);
addEventListener(
  "pointerdown",
  (e) => {
    if (e.pointerType !== "touch") return;
    px = e.clientX;
    py = e.clientY;
    touch = true;
  },
  { passive: true },
);
root.addEventListener("mouseleave", () => {
  if (!touch) px = null;
});

function eyeTarget(b, now, approveAt) {
  if (b.look) {
    const r = b.look.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }
  if (b.asleep) return null;
  if (px != null && (touch || now - moved < 3500)) return [px, py];
  if (now < glanceEnd && approveAt) return approveAt;
  return null;
}

/* ---------- a bot's computer: the cursor visits each row and marks it; Take control stops it ---------- */
class Computer {
  constructor(el, onRow, onDone) {
    this.el = el;
    this.page = $(".page", el);
    // Rows a narrow screen hides are skipped.
    this.rows = $$("tbody tr", el).filter((r) => !r.classList.contains("hl") && r.offsetParent);
    this.cur = $(".cur", el);
    this.take = $("[data-take]", el);
    this.takeLabel = this.take.textContent;
    this.onRow = onRow;
    this.onDone = onDone;
    this.t = 0;
    this.step = -1;
    this.done = !this.rows.length;
    this.taken = false;
    this.take.addEventListener("click", () => {
      this.taken = !this.taken;
      this.take.setAttribute("aria-pressed", String(this.taken));
      this.take.textContent = this.taken ? this.take.dataset.back : this.takeLabel;
      if (this.taken) this.freeze();
      else this.resume();
    });
  }
  point(i) {
    const pr = this.page.getBoundingClientRect();
    const r = this.rows[i].getBoundingClientRect();
    return [r.left - pr.left + 60, r.top - pr.top + r.height / 2 - 4];
  }
  freeze() {
    const t = getComputedStyle(this.cur).transform;
    this.cur.style.transition = "none";
    this.cur.style.transform = t === "none" ? "" : t;
  }
  moveTo(i) {
    this.cur.style.transition = "";
    const [x, y] = this.point(i);
    this.cur.style.transform = `translate(${x}px,${y}px)`;
    this.stepStart = this.t;
  }
  finish() {
    this.rows.forEach((r, i) => {
      if (!r.classList.contains("hl")) {
        r.classList.add("hl");
        this.onRow?.(r, i);
      }
    });
    this.cur.classList.remove("on");
    this.done = true;
    this.onDone?.();
  }
  tick(dt) {
    if (this.done || this.taken) return;
    if (this.step < 0) {
      const pr = this.page.getBoundingClientRect();
      this.cur.style.transition = "none";
      this.cur.style.transform = `translate(${pr.width - 40}px,${pr.height - 24}px)`;
      void this.cur.offsetWidth;
      this.cur.classList.add("on");
      this.step = 0;
      this.t = 0;
      requestAnimationFrame(() => this.moveTo(0));
      return;
    }
    this.t += dt;
    const into = this.t - this.stepStart;
    const row = this.rows[this.step];
    if (into >= 1100 && !row.classList.contains("hl")) {
      row.classList.add("hl");
      this.onRow?.(row, this.step);
    }
    if (into >= 1500) {
      if (this.step === this.rows.length - 1) {
        this.done = true;
        this.onDone?.();
        return;
      }
      this.step += 1;
      this.moveTo(this.step);
    }
  }
  resume() {
    if (this.step >= 0 && !this.done && !this.taken) this.moveTo(this.step);
  }
}

/* ---------- the hero: Sora waits at first paint; Allow once lands the seal ---------- */
const H = {};
let heroT = 0;
let askT = 0;
let outcome = null;
let heroLeft = false;
let ptrInside = false;
let focusInside = false;
const ratio = new Map();
const fired = new Set();
let pc1;
let pc2;

function setLine(row, text, dot) {
  const li = $(`[data-row="${row}"]`);
  const line = $("[data-line]", li);
  if (dot === null) $(".st", li)?.remove();
  if (reduce) {
    line.textContent = text;
    return;
  }
  line.classList.add("swap");
  setTimeout(() => {
    line.textContent = text;
    line.classList.remove("swap");
  }, 300);
}
function setupHero() {
  H.demo = $("#demo");
  H.ask = $("#ask");
  H.acts = $("#acts");
  H.approve = $("#approve");
  H.result = $("#result");
  H.resultT = $("#result-t");
  H.seal = $("#seal");
  H.step3 = $("#step3");
  H.pillSt = $("#pill-st");
  H.saved = $$(".rail .row").map((li) => [li, li.innerHTML]);
  H.approve.addEventListener("click", () => decide("approve", false));
  $("#deny").addEventListener("click", () => decide("deny", false));
  H.demo.addEventListener("pointerenter", () => (ptrInside = true));
  H.demo.addEventListener("pointerleave", () => (ptrInside = false));
  H.demo.addEventListener("focusin", () => (focusInside = true));
  H.demo.addEventListener("focusout", (e) => (focusInside = H.demo.contains(e.relatedTarget)));
}
const sora = () => botsOf("#demo .bot[data-bot=sora]");
function decide(kind, byTimer) {
  if (outcome) return;
  outcome = kind;
  const words = H.demo.dataset;
  const finish = () => {
    H.acts.hidden = true;
    const text = kind === "deny" ? words.denied : byTimer ? words.timer : words.done;
    H.seal.hidden = kind === "deny";
    H.resultT.textContent = text;
    if (kind === "approve") H.step3.classList.add("done");
    setLine("sora", text, null);
    H.pillSt.hidden = true;
    H.result.hidden = false;
    if (kind === "approve") stamp(H.seal);
    for (const b of sora()) {
      b.el.dataset.state = "rest";
      b.look = null;
    }
    if (kind === "approve") hop("#demo .bot[data-bot=sora]");
    announce(text);
    if (!byTimer) H.result.focus();
  };
  if (kind === "approve" && !byTimer && !reduce) {
    H.approve.classList.add("press");
    setTimeout(finish, 150);
  } else finish();
}
function resetHero() {
  for (const [li, html] of H.saved) li.innerHTML = html;
  bots = bots.filter((b) => b.el.isConnected).concat(makeBots($$(".rail .bot")));
  restEyes();
  H.pillSt.hidden = false;
  H.acts.hidden = false;
  H.approve.classList.remove("press");
  H.result.hidden = true;
  H.step3.classList.remove("done");
  H.seal.classList.remove("stamp");
  heroT = 0;
  askT = 0;
  outcome = null;
  fired.clear();
}
const HERO_EVENTS = [
  [
    600,
    () => {
      for (const b of sora()) {
        b.look = H.approve;
        b.el.dataset.state = "waiting";
      }
    },
  ],
  [2400, () => setLine("yuki", H.demo.dataset.yuki, null)],
  [5200, () => setLine("kumo", H.demo.dataset.kumo, null)],
];

function setupComputers() {
  pc1 = new Computer($("#comp"));
  const box = $("#comp2");
  const count = $(".ph span", box);
  let checked = $$("tbody tr.hl", box).length;
  pc2 = new Computer(box, (row) => {
    const tag = $(".tag", row);
    tag.textContent = tag.dataset.to;
    tag.classList.add(tag.dataset.to === $(".tag.ok", box).textContent ? "ok" : "no");
    checked += 1;
    count.textContent = box.dataset.checked.replace("{n}", checked);
  });
}

/* ---------- asks first: each card's answer, as the chat writes it ---------- */
function setupAsks() {
  for (const li of $$("#asks .aq")) {
    const [yes, no] = $$(".aqa button", li);
    const settle = (approved) => {
      const out = document.createElement("span");
      out.className = "done";
      out.tabIndex = -1;
      out.innerHTML = approved ? SEAL : "";
      out.append(approved ? li.dataset.done : li.dataset.denied);
      $(".aqa", li).replaceChildren(out);
      li.classList.add("ok");
      if (approved) stamp($(".hanko", out));
      out.focus();
      announce(approved ? li.dataset.done : li.dataset.denied);
    };
    yes.addEventListener("click", () => {
      if (reduce) return settle(true);
      yes.classList.add("press");
      setTimeout(() => settle(true), 150);
    });
    no.addEventListener("click", () => settle(false));
  }
}

/* ---------- routines, memory, integrations ---------- */
function setupControls() {
  const pausedWord = $("#day").dataset.paused;
  for (const sw of $$("#day .sw")) {
    const sum = $(".sum", sw.closest("li"));
    sw.addEventListener("click", () => {
      const on = sw.getAttribute("aria-checked") !== "true";
      sw.setAttribute("aria-checked", String(on));
      if (on) sum.textContent = sum.dataset.was;
      else {
        sum.dataset.was = sum.textContent;
        sum.textContent = pausedWord;
      }
    });
  }
  // Undo takes the line out of the bot's notes, as in the app.
  for (const btn of $$(".notes .pill"))
    btn.addEventListener("click", () => btn.closest("li").remove());
  const connect = $(".al .pill");
  connect.addEventListener("click", () => {
    const s = document.createElement("span");
    s.className = "on";
    s.textContent = connect.dataset.on;
    connect.replaceWith(s);
  });
}

/* ---------- the one loop: only the scene most in view moves, never in a hidden tab ---------- */
let raf = 0;
let last = 0;
const running = () => !reduce && !paused;
function start() {
  if (raf || !running()) return;
  last = performance.now();
  raf = requestAnimationFrame(tick);
}
function stop() {
  cancelAnimationFrame(raf);
  raf = 0;
}
function tick(now) {
  raf = 0;
  if (!running() || document.hidden) return;
  const dt = Math.min(now - last, 50);
  last = now;
  const rDemo = ratio.get(H.demo) || 0;
  const rC2 = ratio.get(pc2.el) || 0;
  const heroActive = rDemo >= 0.5 && rDemo >= rC2;
  if (heroActive && !outcome) {
    heroT += dt;
    for (const [at, fn] of HERO_EVENTS)
      if (heroT >= at && !fired.has(at)) {
        fired.add(at);
        fn();
      }
  }
  if (heroActive && heroT > 900) pc1.tick(dt);
  // The demo timer: only while the ask is in view and nobody is pointing or typing in the window.
  const timerOn = !outcome && (ratio.get(H.ask) || 0) >= 0.5 && !ptrInside && !focusInside;
  askT = timerOn ? askT + dt : 0;
  if (askT >= 8000) decide("approve", true);
  if (rC2 >= 0.5 && rC2 > rDemo) pc2.tick(dt);
  const hana = $("#hana2");
  const state = rDemo === 0 && !$("#asks .aq:nth-child(2).ok") ? "waiting" : "rest";
  if (hana.dataset.state !== state) hana.dataset.state = state;

  const approveAt =
    !outcome && (ratio.get(H.ask) || 0) > 0
      ? (() => {
          const r = H.approve.getBoundingClientRect();
          return [r.left + r.width / 2, r.top + r.height / 2];
        })()
      : null;
  if (!touch && !glanced && now - moved >= 3500) {
    glanced = true;
    glanceEnd = now + 1500;
  }
  const k = 1 - Math.exp((-dt / 1000) * 10);
  const changed = [];
  for (const b of bots) {
    const r = b.el.getBoundingClientRect();
    if (r.bottom < -50 || r.top > innerHeight + 50 || r.width === 0) continue;
    const target = eyeTarget(b, now, approveAt);
    let tx = 0;
    let ty = 0;
    if (target) {
      const vx = target[0] - (r.left + r.width / 2);
      const vy = target[1] - (r.top + r.height / 2);
      const len = Math.hypot(vx, vy) || 1;
      const reach = Math.min(1, len / 60);
      tx = (vx / len) * reach * b.lim[0];
      ty = clamp((vy / len) * reach * b.lim[1] * 1.4, b.lim[1]);
    }
    b.x += (tx - b.x) * k;
    b.y += (ty - b.y) * k;
    b.open += ((b.asleep ? ASLEEP : 1) - b.open) * (1 - Math.exp((-dt / 1000) * 6));
    let blink = 1;
    if (!b.asleep) {
      if (now >= b.next) {
        b.blinkAt = now;
        b.next = now + rnd(2500, 6000);
      }
      const p = (now - b.blinkAt) / 120;
      if (p < 1) blink = 1 - 0.9 * Math.sin(Math.PI * p);
    }
    const s = `translate(${b.x.toFixed(2)}px,${b.y.toFixed(2)}px) scaleY(${(b.open * blink).toFixed(3)})`;
    if (s !== b.str) {
      b.str = s;
      changed.push(b);
    }
  }
  // Finish reading every eye's position before changing any transforms.
  for (const b of changed) b.eyes.style.transform = b.str;
  raf = requestAnimationFrame(tick);
}

function setupObservers() {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        ratio.set(e.target, e.isIntersecting ? e.intersectionRatio : 0);
        // After an outcome the scene rests; it starts over once it has left the screen and come back.
        if (e.target !== H.demo) continue;
        if (!e.isIntersecting && outcome) heroLeft = true;
        else if (e.isIntersecting && heroLeft) {
          heroLeft = false;
          resetHero();
        }
      }
    },
    { threshold: [0, 0.25, 0.5, 0.75, 1] },
  );
  for (const el of [H.demo, H.ask, pc2.el]) io.observe(el);
  const once = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        $(".peek", e.target).classList.add("on");
        once.unobserve(e.target);
      }
    },
    { threshold: 0.5 },
  );
  for (const el of $$("[data-peek], .dl.store")) once.observe(el);
}

/* ---------- the close: hovering or focusing Download wakes the six ---------- */
function setupClose() {
  const dl = $("#close-dl");
  const six = botsOf(".six .bot");
  let timers = [];
  const wake = (on) => {
    for (const t of timers) clearTimeout(t);
    timers = six.map((b, i) =>
      setTimeout(() => {
        b.asleep = !on;
        b.look = on ? dl : null;
      }, i * 60),
    );
  };
  dl.addEventListener("pointerenter", () => wake(true));
  dl.addEventListener("focus", () => wake(true));
  dl.addEventListener("pointerleave", () => wake(false));
  dl.addEventListener("blur", () => wake(false));
}

function applyMotion() {
  root.classList.toggle("motion", !reduce);
  root.classList.toggle("paused", paused);
  if (reduce) {
    stop();
    restEyes();
    for (const b of sora()) b.el.dataset.state = "rest";
    $("#hana2").dataset.state = "rest";
    for (const c of [pc1, pc2]) if (!c.done) c.finish();
  } else if (!paused) start();
  else stop();
}

addEventListener("DOMContentLoaded", () => {
  setupDownloads();
  setupLogo();
  setupBots();
  setupHero();
  setupComputers();
  setupAsks();
  setupControls();
  setupClose();
  setupObservers();
  restEyes();
  $("#pause").addEventListener("click", (e) => {
    paused = !paused;
    e.currentTarget.setAttribute("aria-pressed", String(paused));
    for (const c of [pc1, pc2]) paused ? c.freeze() : c.resume();
    applyMotion();
  });
  motionQuery.addEventListener("change", (e) => {
    reduce = e.matches;
    applyMotion();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) start();
  });
  applyMotion();
  // The dragon draws itself once; then its mask goes, so the finished animal is plain image.
  for (const d of $$(".drg")) d.addEventListener("animationend", () => d.classList.add("drawn"));
});
