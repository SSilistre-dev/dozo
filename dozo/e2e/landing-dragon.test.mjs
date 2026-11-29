// The home page's dragon is three images written by dozo/landing/dragon.mjs, plus its open eyes,
// which the generator draws into the pages over the image; the output is committed. This holds the
// committed files and pages to the generator and to what the site's CSP lets an image hold (no style
// or script of its own), keeps its red the logo's, and keeps its eyes seen against the visor.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { eyes, EYED_PAGES, render } from "../landing/dragon.mjs";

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
    assert.deepEqual(
      [...new Set(svg.match(/#[0-9A-Fa-f]{6}\b/g))],
      ["#C8372D"],
      `${path}: one colour`,
    );
  }
  const out = render();
  // Open eyes are the page's, not the image's; closed ones are two lids, over a plan that is not on sale.
  assert.doesNotMatch(out.get("dragon-hero.svg"), /<circle/);
  assert.doesNotMatch(out.get("dragon-head.svg"), /<circle/);
  assert.doesNotMatch(out.get("dragon-plans.svg"), /<circle/);
  assert.match(out.get("dragon-plans.svg"), /d="M22\.9 32\.9q/);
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
    assert.match(svg, /^<svg class="[^"]+ deye" viewBox="[-\d. ]+" width="\d+" height="\d+" aria-hidden="true">/);
    assert.match(svg, /<g class="eyes"><circle cx="25\.95"[^>]*\/><circle cx="38\.05"[^>]*\/><\/g>/);
    assert.doesNotMatch(svg, /fill=|#[0-9A-Fa-f]{3,6}\b|<style|style=/);
  }
});

// The visor is a hole onto the page, so the eyes are its opposite: the logo's ink in each theme.
test("the eyes are the logo's ink, at least 3:1 against the visor in both themes", () => {
  const css = read("landing.css");
  assert.match(css, /\.deye\{fill:var\(--logo\)\}/);
  const theme = (sel) => {
    const at = css.indexOf(`${sel}{`);
    assert.ok(at >= 0, sel);
    return css.slice(at, css.indexOf("}", at));
  };
  const hex = (block, name) => block.match(new RegExp(`--${name}:(#[0-9a-fA-F]{6})`))?.[1];
  const ink = {
    dark: css.match(/\.lock,\.deye\{--logo:(#[0-9a-fA-F]{6})\}/)?.[1],
    light: css.match(/:root\[data-theme="light"\] :is\(\.lock,\.deye\)\{--logo:(#[0-9a-fA-F]{6})\}/)?.[1],
  };
  const visor = { dark: hex(theme(":root"), "bg"), light: hex(theme(':root[data-theme="light"]'), "bg") };
  const lum = (h) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const t of ["dark", "light"]) {
    assert.ok(ink[t] && visor[t], t);
    const [a, b] = [lum(ink[t]), lum(visor[t])].sort((x, y) => y - x);
    assert.ok((a + 0.05) / (b + 0.05) >= 3, `${t}: ${ink[t]} on ${visor[t]}`);
  }
});
