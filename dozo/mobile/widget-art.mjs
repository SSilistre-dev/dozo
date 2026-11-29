#!/usr/bin/env node
// Writes apps/mobile/ios-widgets/dozo-widget-art.swift: the six bot faces and the sleeping dragon of
// the home-screen widget as SwiftUI path data. The faces are the app's own drawings
// (packages/core/src/dozo-avatar-art.ts, read as text: this runs in a bare Node image without the
// workspace installed); the dragon's head, visor and closed lids are the landing page's
// (dozo/landing/dragon-head.svg and dragon-plans.svg, written by dozo/landing/dragon.mjs), and its
// short coil is the approved widget mockup's. Every shape comes out as absolute M, L, C, Q and Z
// with its transform applied and arcs turned into curves, so the Swift side only has to read them.
// The output is committed; dozo/mobile/widget-art.test.mjs fails when it differs.
// Run: docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/r" -w /r node:24.22-slim node dozo/mobile/widget-art.mjs
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const repo = (rel) => fileURLToPath(new URL(`../../${rel}`, import.meta.url));
export const OUTPUT = repo("apps/mobile/ios-widgets/dozo-widget-art.swift");
const ART_SOURCE = "packages/core/src/dozo-avatar-art.ts";
const LINE_WIDTH = 2.6;

// ---- reading the app's drawings ------------------------------------------------------------

/** The object literal assigned to `name` in the TypeScript source, evaluated as plain data. */
function literal(source, name) {
  const start = source.indexOf(`export const ${name}`);
  if (start < 0) throw new Error(`${ART_SOURCE}: no ${name}`);
  const open = source.indexOf("= {", start) + 2;
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{" || source[i] === "[") depth++;
    if (source[i] === "}" || source[i] === "]") depth--;
    if (depth === 0) return runInNewContext(`(${source.slice(open, i + 1)})`, {});
  }
  throw new Error(`${ART_SOURCE}: ${name} does not end`);
}

/** The characters' shapes and the eyes' sleeping scale, from the app's art file. */
export function avatarArt() {
  const source = readFileSync(repo(ART_SOURCE), "utf8");
  const sleep = source.match(/sleepScale: ([\d.]+)/);
  if (!sleep) throw new Error(`${ART_SOURCE}: no sleepScale`);
  return { art: literal(source, "DOZO_AVATAR_ART"), sleepScale: Number(sleep[1]) };
}

// ---- geometry ------------------------------------------------------------------------------

const IDENTITY = [1, 0, 0, 1, 0, 0];
/** a·b for affine matrices [a b c d e f] (x' = a x + c y + e, y' = b x + d y + f). */
const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** An SVG transform list as one matrix: translate, rotate (about a point) and scale. */
export function matrix(transform = "") {
  let out = IDENTITY;
  for (const [, kind, list] of String(transform).matchAll(/(\w+)\(([^)]*)\)/g)) {
    const v = list
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    let step;
    if (kind === "translate") step = [1, 0, 0, 1, v[0], v[1] ?? 0];
    else if (kind === "scale") step = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
    else if (kind === "rotate") {
      const r = (v[0] * Math.PI) / 180;
      const [cx = 0, cy = 0] = v.slice(1);
      step = multiply(
        multiply([1, 0, 0, 1, cx, cy], [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]),
        [1, 0, 0, 1, -cx, -cy],
      );
    } else throw new Error(`transform ${kind} is not supported`);
    out = multiply(out, step);
  }
  return out;
}

/** One SVG arc as cubic curves of at most a quarter turn each (SVG 1.1, F.6.5 and F.6.6). */
function arcToCubics([x1, y1], rxIn, ryIn, angle, large, sweep, [x2, y2]) {
  if (x1 === x2 && y1 === y2) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (!rx || !ry) return [["L", x2, y2]];
  const phi = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const xp = cos * dx + sin * dy;
  const yp = -sin * dx + cos * dy;
  const lambda = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lambda > 1) [rx, ry] = [rx * Math.sqrt(lambda), ry * Math.sqrt(lambda)];
  const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  const root =
    (large === sweep ? -1 : 1) *
    Math.sqrt(Math.max(0, num / (rx * rx * yp * yp + ry * ry * xp * xp)));
  const cxp = (root * rx * yp) / ry;
  const cyp = (-root * ry * xp) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angleOf = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const start = angleOf(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let delta = angleOf((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const parts = Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9);
  const step = delta / parts;
  const k = (4 / 3) * Math.tan(step / 4);
  const point = (t) => [
    cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin,
    cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos,
  ];
  const tangent = (t) => [
    -rx * Math.sin(t) * cos - ry * Math.cos(t) * sin,
    -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos,
  ];
  const out = [];
  for (let i = 0; i < parts; i++) {
    const a = start + i * step;
    const b = a + step;
    const [p0, p3] = [point(a), point(b)];
    const [t0, t3] = [tangent(a), tangent(b)];
    const end = i === parts - 1 ? [x2, y2] : p3;
    out.push([
      "C",
      p0[0] + k * t0[0],
      p0[1] + k * t0[1],
      p3[0] - k * t3[0],
      p3[1] - k * t3[1],
      ...end,
    ]);
  }
  return out;
}

const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, Q: 4, A: 7, Z: 0 };

/** An SVG path string as absolute M, L, C, Q and Z commands. */
function absolute(d) {
  const out = [];
  let current = [0, 0];
  let start = [0, 0];
  for (const [, letter, args] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const upper = letter.toUpperCase();
    const size = ARITY[upper];
    if (size === undefined) throw new Error(`path command ${letter} is not supported`);
    const relative = letter !== upper;
    const v = (args.match(/-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/gi) ?? []).map(Number);
    if (upper === "Z") {
      out.push(["Z"]);
      current = start;
      continue;
    }
    for (let at = 0, first = true; at + size <= v.length; at += size, first = false) {
      const a = v.slice(at, at + size);
      const [ox, oy] = relative ? current : [0, 0];
      const xy = (i) => [a[i] + ox, a[i + 1] + oy];
      if (upper === "M" && first) {
        current = start = xy(0);
        out.push(["M", ...current]);
      } else if (upper === "M" || upper === "L") {
        current = xy(0);
        out.push(["L", ...current]);
      } else if (upper === "H") {
        current = [a[0] + (relative ? current[0] : 0), current[1]];
        out.push(["L", ...current]);
      } else if (upper === "V") {
        current = [current[0], a[0] + (relative ? current[1] : 0)];
        out.push(["L", ...current]);
      } else if (upper === "C") {
        out.push(["C", ...xy(0), ...xy(2), ...xy(4)]);
        current = xy(4);
      } else if (upper === "Q") {
        out.push(["Q", ...xy(0), ...xy(2)]);
        current = xy(2);
      } else {
        const end = xy(5);
        out.push(...arcToCubics(current, a[0], a[1], a[2], a[3], a[4], end));
        current = end;
      }
    }
  }
  return out;
}

/** A circle or an ellipse as an SVG path with two half arcs. */
const ellipse = (cx, cy, rx, ry) =>
  `M${cx - rx} ${cy}A${rx} ${ry} 0 1 1 ${cx + rx} ${cy}A${rx} ${ry} 0 1 1 ${cx - rx} ${cy}Z`;

/** A rectangle with round corners as an SVG path. */
function rect(x, y, w, h, rIn = 0) {
  const r = Math.min(rIn, w / 2, h / 2);
  if (!r) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
  return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
}

const fmt = (n) => {
  const v = Math.round(n * 100) / 100;
  return Object.is(v, -0) ? "0" : String(v);
};

/** One drawn element (its tag and attributes) as the widget's path text, in its parent's space. */
export function normalize(shape, parent = IDENTITY) {
  const n = (name) => Number(shape[name] ?? 0);
  let d;
  if (shape.tag === "path") d = String(shape.d);
  else if (shape.tag === "circle") d = ellipse(n("cx"), n("cy"), n("r"), n("r"));
  else if (shape.tag === "ellipse") d = ellipse(n("cx"), n("cy"), n("rx"), n("ry"));
  else if (shape.tag === "rect") d = rect(n("x"), n("y"), n("width"), n("height"), n("rx"));
  else throw new Error(`shape ${shape.tag} is not supported`);
  // A circle's two half arcs come out as four quarter curves.
  const m = multiply(parent, matrix(shape.transform));
  return absolute(d)
    .map(([letter, ...v]) => {
      const points = [];
      for (let i = 0; i < v.length; i += 2) points.push(...apply(m, [v[i], v[i + 1]]));
      return [letter, ...points.map(fmt)].join(" ");
    })
    .join(" ");
}

/** The vertical middle of a set of path texts: where closed eyes are squeezed to. */
function middleY(paths) {
  const ys = paths.flatMap((d) =>
    d
      .split(" ")
      .filter((t) => !/^[A-Z]$/.test(t))
      .map(Number)
      .filter((_, i) => i % 2 === 1),
  );
  return fmt((Math.min(...ys) + Math.max(...ys)) / 2);
}

// ---- the dragon ----------------------------------------------------------------------------

const landing = (file) => readFileSync(repo(`dozo/landing/${file}`), "utf8");
/** The attributes of an SVG tag's text. */
const attrs = (tag) =>
  Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));

/** The head of dragon-head.svg as drawn by dragon.mjs: what sits inside its placing group. */
function dragonHead() {
  const svg = landing("dragon-head.svg");
  const group = svg.match(/<g transform="[^"]*">(.*)<\/g><\/svg>\s*$/s)?.[1];
  if (!group) throw new Error("dozo/landing/dragon-head.svg: no head group");
  const shapes = [];
  let fill = null;
  for (const [tag] of group.matchAll(/<g [^>]*>|<\/g>|<path [^>]*\/>/g)) {
    if (tag.startsWith("<g")) fill = attrs(tag).fill;
    else if (tag === "</g>") fill = null;
    else shapes.push({ tag: "path", ...attrs(tag), ...(fill ? { fill } : {}) });
  }
  return shapes;
}

/** The two closed lids of the sleeping dragon (dragon-plans.svg). */
function closedLids() {
  const tag = landing("dragon-plans.svg").match(/<path fill="none" stroke="#F4F3F0"[^>]*\/>/)?.[0];
  if (!tag) throw new Error("dozo/landing/dragon-plans.svg: no closed lids");
  return { tag: "path", ...attrs(tag) };
}

// The coil, its scales and its tail fin, and where the head sits on it: the approved mockup's
// (a 190 x 100 box). The body is a ring around this spine, `RING` from it on each side.
const SPINE = [
  [
    [84, 52],
    [112, 40],
    [150, 40],
    [166, 58],
  ],
  [
    [166, 58],
    [180, 74],
    [156, 88],
    [120, 86],
  ],
  [
    [120, 86],
    [92, 84],
    [74, 90],
    [52, 84],
  ],
];
const RING = 7.75;
const FIN = "M52 84C44 76 34 76 28 80C36 82 38 86 34 92C40 90 46 88 52 84Z";
const HEAD_AT = "translate(72 54) scale(-0.95 0.95) translate(-14 -40)";

/** The ring around the spine: one side, a round end, the other side back, a round start. */
function coil() {
  const pts = [];
  for (const [p0, c1, c2, p3] of SPINE) {
    for (let i = pts.length ? 1 : 0; i <= 24; i++) {
      const t = i / 24;
      const u = 1 - t;
      const at = (k) =>
        u * u * u * p0[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * p3[k];
      const tan = (k) =>
        3 * u * u * (c1[k] - p0[k]) + 6 * u * t * (c2[k] - c1[k]) + 3 * t * t * (p3[k] - c2[k]);
      const len = Math.hypot(tan(0), tan(1)) || 1;
      pts.push({ x: at(0), y: at(1), nx: -tan(1) / len, ny: tan(0) / len });
    }
  }
  const side = (s) => pts.map((p) => [p.x + s * p.nx * RING, p.y + s * p.ny * RING]);
  const [left, right] = [side(1), side(-1).reverse()];
  const line = (list) => list.map(([x, y]) => `L${x} ${y}`).join("");
  const cap = ([x, y]) => `A${RING} ${RING} 0 0 0 ${x} ${y}`;
  return `M${left[0][0]} ${left[0][1]}${line(left.slice(1))}${cap(right[0])}${line(right.slice(1))}${cap(left[0])}Z`;
}

/** Nine small half rounds along the top of the coil, opening toward the head. */
function scales() {
  let d = "";
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const x = 98 + t * 56;
    const y = 49 - Math.sin(t * Math.PI) * 4 + t * 4;
    d += `M${(x - 3.5).toFixed(1)} ${y.toFixed(1)}a3.6 3.6 0 0 0 7 0`;
  }
  return d;
}

/** The dragon's shapes, back to front, as the widget's paints. */
function dragon() {
  const out = [
    { paint: "redLine", width: 1.5, d: normalize({ tag: "path", d: coil() }) },
    { paint: "redLine", width: 1.1, opacity: 0.85, d: normalize({ tag: "path", d: scales() }) },
    { paint: "red", d: normalize({ tag: "path", d: FIN }) },
  ];
  const at = matrix(HEAD_AT);
  for (const shape of dragonHead()) {
    const d = normalize(shape, at);
    if (shape.fill === "#1F2A44") out.push({ paint: "band", d });
    else if (shape.fill === "none")
      out.push({ paint: "redLine", width: Number(shape["stroke-width"]), d });
    else out.push({ paint: "red", evenOdd: shape["fill-rule"] === "evenodd", d });
  }
  const lids = closedLids();
  out.push({ paint: "lid", width: Number(lids["stroke-width"]), d: normalize(lids, at) });
  return out;
}

// ---- Swift ---------------------------------------------------------------------------------

function shapeLine({ paint, d, width, opacity, eyes, evenOdd }) {
  const parts = [`paint: .${paint}`, `d: "${d}"`];
  if (width !== undefined) parts.push(`width: ${fmt(width)}`);
  if (opacity !== undefined) parts.push(`opacity: ${opacity}`);
  if (eyes) parts.push("eyes: true");
  if (evenOdd === false) parts.push("evenOdd: false");
  return `      DozoArtShape(${parts.join(", ")}),`;
}

export function render() {
  const { art, sleepScale } = avatarArt();
  const characters = Object.entries(art).map(([name, shapes]) => {
    const drawn = shapes.map(([part, tag, paint, a]) => ({
      paint,
      eyes: part === "eyes",
      width: paint === "line" ? LINE_WIDTH : undefined,
      d: normalize({ tag, ...a }),
    }));
    const eyeY = middleY(drawn.filter((s) => s.eyes).map((s) => s.d));
    return [
      `    "${name}": DozoArtCharacter(eyeCenterY: ${eyeY}, shapes: [`,
      ...drawn.map(shapeLine),
      "    ]),",
    ].join("\n");
  });
  return `// Generated by dozo/mobile/widget-art.mjs from packages/core/src/dozo-avatar-art.ts and the
// landing page's dragon (dozo/landing/dragon-head.svg, dragon-plans.svg). Do not edit by hand:
// run the generator; dozo/mobile/widget-art.test.mjs holds this file to it.
import CoreGraphics

/// One drawn element: what paints it and its outline, as absolute M, L, C, Q and Z commands.
struct DozoArtShape {
  enum Paint { case body, line, accent, red, redLine, band, lid }
  let paint: Paint
  let d: String
  /// The stroke width of a line, in the drawing's own units.
  var width: CGFloat = 0
  var opacity: Double = 1
  /// Part of the eyes, which a sleeping face squeezes to \`DozoArt.sleepScale\`.
  var eyes = false
  /// Filled even-odd, so the visor stays a hole; the app's art paints every face shape this way.
  var evenOdd = true
}

/// A character's shapes, back to front, on the 64 x 64 canvas, and the middle of its eyes.
struct DozoArtCharacter {
  let eyeCenterY: CGFloat
  let shapes: [DozoArtShape]
}

enum DozoArt {
  static let canvas: CGFloat = 64
  static let sleepScale: CGFloat = ${sleepScale}
  static let characters: [String: DozoArtCharacter] = [
${characters.join("\n")}
  ]
  /// The sleeping dragon, in a 190 x 100 box.
  static let dragonSize = CGSize(width: 190, height: 100)
  static let dragon: [DozoArtShape] = [
${dragon().map(shapeLine).join("\n")}
  ]
}
`;
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  writeFileSync(OUTPUT, render());
  console.log(`wrote ${OUTPUT}`);
}
