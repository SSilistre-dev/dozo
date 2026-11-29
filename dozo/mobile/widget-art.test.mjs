// The widget's drawings are generated from the app's own art (packages/core/src/dozo-avatar-art.ts)
// and the landing page's dragon; the Swift file is committed. This holds it to the generator and
// checks the generator's path arithmetic, which nothing on Linux can draw.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { avatarArt, normalize, OUTPUT, render } from "./widget-art.mjs";

const numbers = (d) =>
  d
    .split(" ")
    .filter((t) => !/^[MLCQZ]$/.test(t))
    .map(Number);

test("the committed Swift file is what the generator writes", () => {
  assert.equal(
    readFileSync(OUTPUT, "utf8"),
    render(),
    "apps/mobile/ios-widgets/dozo-widget-art.swift is out of date: run node dozo/mobile/widget-art.mjs",
  );
});

test("all six characters, each with its eyes and accessory, and the dragon's red, visor and lids", () => {
  const swift = render();
  const { art } = avatarArt();
  assert.deepEqual(Object.keys(art), ["sora", "kumo", "hana", "taro", "yuki", "mochi"]);
  for (const name of Object.keys(art)) {
    const block = swift.slice(swift.indexOf(`"${name}": DozoArtCharacter(`));
    const body = block.slice(0, block.indexOf("\n    ]),"));
    assert.match(body, /eyes: true/, `${name}: eyes`);
    assert.match(body, /paint: \.accent/, `${name}: accessory`);
    assert.equal(
      (body.match(/DozoArtShape\(/g) ?? []).length,
      art[name].length,
      `${name}: one shape per drawn element`,
    );
  }
  const dragon = swift.slice(swift.indexOf("static let dragon"));
  for (const paint of ["red", "redLine", "band", "lid"])
    assert.match(dragon, new RegExp(`paint: \\.${paint}\\b`), `dragon: ${paint}`);
  assert.doesNotMatch(swift, /#[0-9a-f]{3,8}|Color\(/i, "colours live in the views, not here");
});

test("paths come out as absolute moves, lines and curves only, with plain numbers", () => {
  const arity = { M: 2, L: 2, C: 6, Q: 4, Z: 0 };
  for (const [, text] of render().matchAll(/d: "([^"]*)"/g)) {
    const tokens = text.split(" ");
    assert.equal(tokens[0], "M", text);
    for (let at = 0; at < tokens.length; ) {
      const size = arity[tokens[at]];
      assert.notEqual(size, undefined, `${tokens[at]} in ${text}`);
      const args = tokens.slice(at + 1, at + 1 + size);
      assert.ok(args.length === size && args.every((t) => /^-?\d+(\.\d+)?$/.test(t)), text);
      at += 1 + size;
    }
  }
});

test("relative commands, transforms and arcs land where SVG puts them", () => {
  assert.equal(normalize({ tag: "path", d: "M1 2l3 4h1v-1z" }), "M 1 2 L 4 6 L 5 6 L 5 5 Z");
  assert.equal(
    normalize({ tag: "path", d: "M0 0L10 0", transform: "translate(5 5) rotate(90)" }),
    "M 5 5 L 5 15",
  );
  assert.equal(normalize({ tag: "path", d: "M0 0L1 0", transform: "scale(-2 3)" }), "M 0 0 L -2 0");
  // A half circle from (0,0) to (10,0) through (5,-5) (sweep 1 goes clockwise on screen, up first).
  const arc = numbers(normalize({ tag: "path", d: "M0 0A5 5 0 0 1 10 0" }));
  assert.deepEqual(arc.slice(-2), [10, 0]);
  assert.ok(Math.min(...arc.filter((_, i) => i % 2 === 1)) < -4.9, "the curve rises to y = -5");
  // A circle becomes four quarter curves around its centre, whatever its rotation.
  const circle = numbers(
    normalize({ tag: "circle", cx: 10, cy: 10, r: 2, transform: "rotate(30 10 10)" }),
  );
  assert.equal(circle.length, 2 + 4 * 6);
  // Each curve ends on the circle; its control points lie a little outside it.
  const ends = [0, 6, 12, 18, 24].map((at) => circle.slice(at, at + 2));
  for (const [x, y] of ends)
    assert.ok(Math.abs(Math.hypot(x - 10, y - 10) - 2) < 0.02, `${x} ${y}`);
});

test("an unknown path command or shape stops the generator instead of drawing it wrong", () => {
  assert.throws(() => normalize({ tag: "path", d: "M0 0S1 1 2 2" }), /S/);
  assert.throws(() => normalize({ tag: "polygon", points: "0 0 1 1" }), /polygon/);
});
