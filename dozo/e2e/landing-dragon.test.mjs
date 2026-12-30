// The home page's dragon is three images written by dozo/landing/dragon.mjs, plus its open eyes,
// which the generator draws into the pages over the image; the output is committed. This holds the
// committed files and pages to the generator and to what the site's CSP lets an image hold (no style
// or script of its own), keeps its red the logo's, and keeps its eyes seen against its night-blue visor.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { EYED_PAGES, eyes, render } from "../landing/dragon.mjs";

const RED = "#C8372D";
const BAND = "#1F2A44";
const EYE = "#F4F3F0";
const read = (path) => readFileSync(new URL(`../landing/${path}`, import.meta.url), "utf8");

test("the committed dragon images are what the generator writes", () => {
  const output = render();
  assert.deepEqual([...output.keys()].sort(), [
    "dragon-head.svg",
    "dragon-hero.svg",
    "dragon-plans.svg",
  ]);
  for (const [path, svg] of output)
    assert.equal(read(path), svg, `${path} is out of date: run node dozo/landing/dragon.mjs`);
});

test("each image is plain SVG in the logo's red, and the plans' dragon sleeps", () => {
  for (const [path, svg] of render()) {
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[-\d. ]+">/, path);
    assert.doesNotMatch(
      svg,
      /<style|<script|\son\w+=|href=|url\(/i,
      `${path}: only shapes and attributes`,
    );
    // The logo's red, the visor's night blue and, for the closed lids, the eyes' cream.
    assert.deepEqual(
      [...new Set(svg.match(/#[0-9A-Fa-f]{6}\b/g))].sort(),
      (path === "dragon-plans.svg" ? [EYE, RED, BAND] : [RED, BAND]).sort(),
      `${path}: its colours`,
    );
    assert.ok(svg.includes(`<path fill="${BAND}" stroke="${BAND}"`), `${path}: a night-blue visor`);
  }
  const out = render();
  // Open eyes are the page's, not the image's; closed ones are two lids, over a plan that is not on sale.
  assert.doesNotMatch(out.get("dragon-hero.svg"), /<circle/);
  assert.doesNotMatch(out.get("dragon-head.svg"), /<circle/);
  assert.doesNotMatch(out.get("dragon-plans.svg"), /<circle/);
  assert.match(out.get("dragon-plans.svg"), new RegExp(`stroke="${EYE}"[^>]*d="M22\\.9 32\\.9q`));
});

// Each awake head's eyes sit in the page right after its image, the same markup in every language.
test("the pages carry the generator's eyes over each awake head", () => {
  const vs = (dir) =>
    readdirSync(new URL(`../landing/${dir}`, import.meta.url), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => `${dir}${e.name}/index.html`)
      .concat(`${dir}index.html`);
  const pages = [...EYED_PAGES, ...vs("vs/"), ...vs("tr/vs/")];
  assert.ok(pages.length > 4, "the comparison pages are found");
  for (const page of pages) {
    const html = read(page);
    const places = page.includes("vs/")
      ? [["dragon-head.svg", "vdrg"]]
      : [
          ["dragon-hero.svg", "drg drg-d"],
          ["dragon-head.svg", "drg drg-m"],
        ];
    for (const [file, cls] of places) {
      const img = html.match(new RegExp(`<img class="${cls}" src="[./]*${file}"[^>]*>\\n *`))?.[0];
      assert.ok(img, `${page}: ${file}`);
      assert.ok(
        html.includes(img + eyes(file, cls)),
        `${page}: the eyes over ${file} are out of date: run node dozo/landing/dragon.mjs`,
      );
    }
    assert.equal(
      (html.match(/<svg class="[^"]*\bdeye"/g) ?? []).length,
      places.length,
      `${page}: one set of eyes per awake head`,
    );
  }
  for (const [file, cls] of [
    ["dragon-hero.svg", "drg drg-d"],
    ["dragon-head.svg", "vdrg"],
  ]) {
    const svg = eyes(file, cls);
    // Hidden decoration whose colour is the page's (no fill of its own), with a group the script moves.
    assert.match(
      svg,
      /^<svg class="[^"]+ deye" viewBox="[-\d. ]+" width="\d+" height="\d+" aria-hidden="true">/,
    );
    assert.match(
      svg,
      /<g class="eyes"><circle cx="25\.95"[^>]*\/><circle cx="38\.05"[^>]*\/><\/g>/,
    );
    assert.doesNotMatch(svg, /fill=|#[0-9A-Fa-f]{3,6}\b|<style|style=/);
  }
});

// The visor is the dragon's own night blue, the same in both themes (it is an agent, but a special
// one), so the eyes on it are one cream in both themes too. The band is ringed by the red head, which
// sets it apart; it still never matches either theme's page, so it never reads as a hole onto it.
test("the eyes are cream, at least 4.5:1 against the night-blue visor, which stands out from head and page", () => {
  const css = read("landing.css");
  const fill = css.match(/^\.deye\s*\{\s*fill:\s*(#[0-9a-fA-F]{6})\s*;?\s*\}/m);
  assert.equal(fill?.[1].toUpperCase(), EYE);
  assert.doesNotMatch(
    css,
    /\.deye\s*\{\s*--logo|:is\([^)]*\.deye/,
    "the eyes do not follow the theme",
  );
  const page = [/^:root\s*\{([^}]*)\}/m, /^:root\[data-theme="light"\]\s*\{([^}]*)\}/m].map(
    (selector) =>
      css.match(selector)?.[1].match(/(?:^|;)\s*--bg:\s*(#[0-9a-fA-F]{6})\s*(?:;|$)/)?.[1],
  );
  const lum = (h) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (x, y) => {
    const [a, b] = [lum(x), lum(y)].sort((p, q) => q - p);
    return (a + 0.05) / (b + 0.05);
  };
  assert.ok(ratio(EYE, BAND) >= 4.5, `eyes ${EYE} on visor ${BAND}`);
  assert.ok(ratio(BAND, RED) >= 2.5, `visor ${BAND} against head ${RED}`);
  for (const bg of page) {
    assert.ok(bg, "the page colour is found");
    assert.ok(ratio(BAND, bg) >= 1.25, `visor ${BAND} against the page ${bg}`);
  }
});
