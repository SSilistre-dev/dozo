// Draws the home page's red dragon: dragon-hero.svg (the whole animal around the hero window),
// dragon-head.svg (its head over the window's corner where the window is too narrow for the coil)
// and dragon-plans.svg (asleep over the plan cards, eyes closed). Each is a scaled body along a spine with the
// logo mark as its head. The files are images, so one copy serves both languages and stays cached;
// the site's CSP allows no <style> in them, so every colour is an attribute. An awake head's eyes are
// not in its image: a few lines of SVG drawn into the page over it (eyes()), so landing.js can move them; this script rewrites them in the home pages, vs/build.mjs in
// the comparison pages. The output is committed; dozo/e2e/landing-dragon.test.mjs fails when it
// differs from what this script writes.
// Run: docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/r" -w /r node:24.22-slim node dozo/landing/dragon.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const RED = "#C8372D";
// The visor is night blue, in both themes: the dragon is an agent too, but a special one. The eyes on
// it are cream (the page's CSS gives open ones the same, .deye).
const BAND = "#1F2A44";
const EYE = "#F4F3F0";
const f = (v) => (Math.round(v * 10) / 10).toString();

// The logo mark (dozo/brand/assets) with horns and whiskers; the visor fills the mark's hole, drawn
// first and a little larger so the red covers its edge. Open eyes are the mark's, without a fill (the
// page's CSS gives them the cream); closed, two short lids (the dragon over a plan not on sale sleeps).
const OPEN_EYES = `<circle cx="25.95" cy="32.74" r="3.2"/><circle cx="38.05" cy="31.26" r="3.2"/>`;
const CLOSED_EYES = `<path fill="none" stroke="${EYE}" stroke-width="1.3" stroke-linecap="round" d="M22.9 32.9q3.1 2.3 6.1 0M35 31.4q3.1 2.3 6.1 0"/>`;
const VISOR =
  "M21.6 25.22L42.04 22.71C45.93 22.23 48.7 24.39 49.17 28.28L49.37 29.87C49.97 34.73 47.27 38.19 42.4 38.78L21.96 41.29C18.07 41.77 15.3 39.61 14.83 35.72L14.63 34.13C14.03 29.27 16.73 25.81 21.6 25.22Z";
const HEAD = (eyes) =>
  `<path fill="${BAND}" stroke="${BAND}" stroke-width="1" d="${VISOR}"/>` +
  `<path fill="none" stroke="${RED}" stroke-width="2.6" stroke-linecap="round" d="M27 12q-6 -12 -21 -10M36 10q-3 -10 -15 -14"/>` +
  `<path fill="none" stroke="${RED}" stroke-width="1.5" stroke-linecap="round" d="M54 30c12 2 20 -5 23 -15M52 36c10 8 22 6 28 -2"/>` +
  `<g fill="${RED}"><path fill-rule="evenodd" d="M35 10L45 10C52.35 10 57 14.65 57 22L57 26C57 44.82 47.82 54 29 54L19 54C11.65 54 7 49.35 7 42L7 38C7 19.18 16.18 10 35 10Z${VISOR}"/>` +
  `<path d="M6.94 22.82C6.89 23.09 6.71 23.9 6.6 24.44C6.5 24.97 6.39 25.51 6.29 26.05C6.19 26.59 6.09 27.13 6 27.68C5.91 28.22 5.82 28.76 5.74 29.3C5.65 29.85 5.57 30.39 5.5 30.94C5.42 31.48 5.35 32.03 5.28 32.57C5.21 33.12 5.15 33.66 5.09 34.21C5.03 34.76 4.95 35.58 4.92 35.86L6.22 34.74L7.2 36.14C7.24 35.88 7.37 35.08 7.46 34.55C7.55 34.01 7.65 33.48 7.75 32.96C7.85 32.43 7.95 31.9 8.06 31.37C8.16 30.85 8.28 30.32 8.39 29.8C8.51 29.27 8.62 28.75 8.75 28.23C8.87 27.71 8.99 27.19 9.12 26.67C9.25 26.15 9.39 25.63 9.53 25.12C9.66 24.6 9.88 23.83 9.95 23.57Z"/>` +
  `<path d="M7.24 22.39C7.13 22.57 6.8 23.11 6.58 23.47C6.37 23.84 6.15 24.2 5.94 24.57C5.73 24.94 5.52 25.31 5.31 25.68C5.1 26.05 4.9 26.42 4.7 26.79C4.5 27.16 4.3 27.54 4.1 27.91C3.91 28.29 3.72 28.67 3.53 29.05C3.34 29.43 3.15 29.81 2.96 30.19C2.78 30.57 2.51 31.15 2.42 31.34L3.88 30.8L4.29 32.3C4.39 32.12 4.7 31.58 4.91 31.22C5.11 30.87 5.33 30.51 5.54 30.16C5.75 29.81 5.97 29.45 6.19 29.1C6.41 28.75 6.63 28.41 6.85 28.06C7.07 27.72 7.3 27.37 7.53 27.03C7.76 26.69 7.99 26.35 8.22 26.01C8.45 25.67 8.69 25.34 8.93 25C9.17 24.67 9.53 24.17 9.65 24.01Z"/>` +
  `<path d="M10.82 21C25.73 17.96 40.65 16.19 55.57 15.71C55.67 15.62 56.38 17.23 56.73 19.08C40.84 19.52 24.94 21.42 9.05 24.77C7.78 28.03 8.96 24.17 10.82 21Z"/>` +
  `<path d="M8.01 20.29L9.38 20.41C10.68 20.53 11.46 21.46 11.35 22.76L11.23 24.13C11.12 25.43 10.18 26.21 8.88 26.1L7.52 25.98C6.21 25.87 5.43 24.93 5.54 23.63L5.66 22.27C5.78 20.96 6.71 20.18 8.01 20.29Z"/></g>` +
  eyes;

// Points one unit apart along a chain of cubic Béziers, each with its tangent and normal.
function sample(segs) {
  const raw = [];
  for (const [p0, c1, c2, p3] of segs) {
    for (let i = raw.length ? 1 : 0; i <= 600; i++) {
      const t = i / 600;
      const u = 1 - t;
      raw.push([
        u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p3[1],
      ]);
    }
  }
  const cum = [0];
  for (let i = 1; i < raw.length; i++)
    cum.push(cum[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
  const pts = [];
  let j = 0;
  for (let L = 0; L <= cum[cum.length - 1]; L += 1) {
    while (j < cum.length - 2 && cum[j + 1] < L) j++;
    const k = (L - cum[j]) / (cum[j + 1] - cum[j] || 1);
    const x = raw[j][0] + (raw[j + 1][0] - raw[j][0]) * k;
    const y = raw[j][1] + (raw[j + 1][1] - raw[j][1]) * k;
    const a = raw[Math.max(0, j - 2)];
    const b = raw[Math.min(raw.length - 1, j + 3)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const tx = (b[0] - a[0]) / len;
    const ty = (b[1] - a[1]) / len;
    pts.push({ x, y, tx, ty, nx: -ty, ny: tx });
  }
  return { pts, total: pts.length - 1 };
}

// The body: its outline, rows of half-round scales opening toward the head (none where a card or
// the window covers them), dorsal spikes on one side and a tail fin.
function body({ segs, width, hidden = [], rows = 4, tailFin = true }) {
  const { pts, total } = sample(segs);
  const W = (L) => width(L / total);
  const inside = (x, y, m) =>
    hidden.some((r) => x > r[0] + m && x < r[2] - m && y > r[1] + m && y < r[3] - m);
  const left = [];
  const right = [];
  for (let L = 0; L <= total; L += 6) {
    const p = pts[L];
    const w = W(L) / 2;
    left.push(`${f(p.x + p.nx * w)} ${f(p.y + p.ny * w)}`);
    right.push(`${f(p.x - p.nx * w)} ${f(p.y - p.ny * w)}`);
  }
  const outline = `M${left.join("L")}L${right.reverse().join("L")}Z`;
  let scales = "";
  for (let i = 0; i < rows; i++) {
    let L = 2 + (i % 2) * 6;
    while (L < total) {
      const w = W(L);
      if (w < 7) break;
      const s = w / rows;
      const r = s / 2;
      const p = pts[Math.round(L)];
      const o = -w / 2 + (i + 0.5) * s;
      const cx = p.x + p.nx * o;
      const cy = p.y + p.ny * o;
      if (!inside(cx, cy, -r)) {
        let d = Math.atan2(p.ty, p.tx) - Math.atan2(p.ny, p.nx);
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d <= -Math.PI) d += 2 * Math.PI;
        scales += `M${f(cx + p.nx * r)} ${f(cy + p.ny * r)}a${f(r)} ${f(r)} 0 0 ${d > 0 ? 1 : 0} ${f(-2 * p.nx * r)} ${f(-2 * p.ny * r)}`;
      }
      L += s * 0.92;
    }
  }
  let spikes = "";
  for (let L = 30; L < total - 40; L += 24) {
    const p = pts[L];
    const w = W(L);
    if (w < 16) continue;
    const bx = p.x + (p.nx * w) / 2;
    const by = p.y + (p.ny * w) / 2;
    if (inside(bx, by, -14)) continue;
    const h = 8 + w * 0.12;
    spikes += `M${f(bx - p.tx * 6)} ${f(by - p.ty * 6)}L${f(bx + p.nx * h + p.tx * 5)} ${f(by + p.ny * h + p.ty * 5)}L${f(bx + p.tx * 9)} ${f(by + p.ty * 9)}Z`;
  }
  let fin = "";
  if (tailFin) {
    const p = pts[total];
    const angle = (Math.atan2(p.ty, p.tx) * 180) / Math.PI + 180;
    fin = `<path fill="${RED}" transform="translate(${f(p.x)} ${f(p.y)}) rotate(${f(angle)}) scale(1.3)" d="M2 0C-8 -11 -20 -12 -30 -7C-23 -6 -19 -3 -17 0C-23 0 -29 3 -33 9C-22 10 -9 8 2 0Z"/>`;
  }
  return (
    `<path fill="none" stroke="${RED}" stroke-width="1.5" stroke-linejoin="round" d="${outline}"/>` +
    `<path fill="none" stroke="${RED}" stroke-width="1.1" stroke-opacity=".85" d="${scales}"/>` +
    (spikes ? `<path fill="${RED}" d="${spikes}"/>` : "") +
    fin
  );
}

// The head's back (local 14,40) sits on the first spine point; mirrored, it faces left.
const place = ([p, k, rot]) =>
  `translate(${f(p[0])} ${f(p[1])}) rotate(${rot}) scale(${-k} ${k}) translate(-14 -40)`;
const head = (at, eyes = "") => `<g transform="${place(at)}">${HEAD(eyes)}</g>`;

const taper = (neck, full, tailStart) => (s) =>
  s < 0.22
    ? neck + (full - neck) * (s / 0.22)
    : s < tailStart
      ? full
      : full * Math.max(0, 1 - (s - tailStart) / (1 - tailStart)) ** 0.75;

// Where each awake head is: its image's viewBox and the head's spine point, scale and turn.
const HERO = { viewBox: "-120 -200 1420 820", at: [[1062, -118], 2, -10] };
const NECK = { viewBox: "0 -140 360 160", at: [[268, -38], 1.25, -6] };
const EYED = { "dragon-hero.svg": HERO, "dragon-head.svg": NECK };

// The open eyes over an image: the same viewBox and box as the <img> before it (its classes), so
// they sit in its visor. The head is mirrored, so the script moves them with x reversed.
export function eyes(file, cls) {
  const { viewBox, at } = EYED[file];
  const [, , w, h] = viewBox.split(" ");
  return `<svg class="${cls} deye" viewBox="${viewBox}" width="${w}" height="${h}" aria-hidden="true"><g transform="${place(at)}"><g class="eyes">${OPEN_EYES}</g></g></svg>`;
}
// The home pages, whose hero shows both awake heads.
export const EYED_PAGES = ["index.html", "tr/index.html"];

const svg = (viewBox, inner) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${inner}</svg>\n`;

// Hero, 1160 px and wider: the window is 1160 x 440 at (0,0). The head looks down from above its top
// right corner, the body goes behind it and coils out under its bottom edge to the left.
const hero = [
  [
    [1062, -118],
    [1112, -112],
    [1136, -64],
    [1112, -8],
  ],
  [
    [1112, -8],
    [1080, 52],
    [900, 104],
    [760, 190],
  ],
  [
    [760, 190],
    [640, 264],
    [470, 344],
    [420, 440],
  ],
  [
    [420, 440],
    [392, 508],
    [300, 552],
    [196, 544],
  ],
  [
    [196, 544],
    [100, 536],
    [-10, 516],
    [-52, 462],
  ],
  [
    [-52, 462],
    [-76, 432],
    [-74, 400],
    [-50, 388],
  ],
];
// Narrower windows: the head and neck only, over the window's top right corner (its right edge at x 360).
const neck = [
  [
    [268, -38],
    [300, -40],
    [318, -22],
    [312, 6],
  ],
  [
    [312, 6],
    [306, 40],
    [250, 60],
    [200, 80],
  ],
];
// Plans: the cards are 0-548 and 572-1120 wide and 310 tall. The head sleeps above Premium, the body
// goes behind the cards and the tail flicks out left of Free.
const plans = [
  [
    [1060, -150],
    [1130, -190],
    [1250, -150],
    [1240, -60],
  ],
  [
    [1240, -60],
    [1232, 0],
    [1100, 20],
    [980, 40],
  ],
  [
    [980, 40],
    [800, 70],
    [700, 180],
    [560, 230],
  ],
  [
    [560, 230],
    [400, 280],
    [200, 250],
    [120, 210],
  ],
  [
    [120, 210],
    [20, 188],
    [-40, 140],
    [-60, 96],
  ],
  [
    [-60, 96],
    [-72, 70],
    [-60, 50],
    [-40, 52],
  ],
];

// Every file this script owns, by its path under dozo/landing/, with the content it should have.
export function render() {
  return new Map([
    [
      "dragon-hero.svg",
      svg(
        HERO.viewBox,
        body({ segs: hero, width: taper(40, 66, 0.62), hidden: [[0, 0, 1160, 440]] }) +
          head(HERO.at),
      ),
    ],
    [
      "dragon-head.svg",
      svg(
        NECK.viewBox,
        body({
          segs: neck,
          width: taper(26, 34, 0.9),
          hidden: [[0, 0, 400, 400]],
          rows: 3,
          tailFin: false,
        }) + head(NECK.at),
      ),
    ],
    [
      "dragon-plans.svg",
      svg(
        "-120 -290 1440 630",
        body({
          segs: plans,
          width: taper(44, 60, 0.55),
          hidden: [
            [0, 0, 548, 310],
            [572, 0, 1120, 310],
          ],
        }) + head([[1060, -150], 1.7, -4], CLOSED_EYES),
      ),
    ],
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [path, content] of render()) writeFileSync(new URL(path, import.meta.url), content);
  for (const page of EYED_PAGES) {
    const url = new URL(page, import.meta.url);
    let html = readFileSync(url, "utf8");
    for (const [file, cls] of [
      ["dragon-hero.svg", "drg drg-d"],
      ["dragon-head.svg", "drg drg-m"],
    ]) {
      const old = new RegExp(`<svg class="${cls} deye"[^>]*>.*?</svg>`);
      if (!old.test(html)) throw new Error(`${page}: no eyes over ${file}`);
      html = html.replace(old, eyes(file, cls));
    }
    writeFileSync(url, html);
  }
}
