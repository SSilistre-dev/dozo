// The home page's dragon is three images written by dozo/landing/dragon.mjs; the output is
// committed. This holds the committed files to the generator and to what the site's CSP lets an
// image hold (no style or script of its own), and keeps its red the logo's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { render } from "../landing/dragon.mjs";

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
  // Open eyes are circles in the head; closed ones are two lids, over a plan that is not on sale.
  assert.match(out.get("dragon-hero.svg"), /<circle cx="25\.95"/);
  assert.doesNotMatch(out.get("dragon-plans.svg"), /<circle/);
  assert.match(out.get("dragon-plans.svg"), /d="M22\.9 32\.9q/);
});
