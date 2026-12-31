// Every landing page with a footer ends with the maker's line, drawn like a bot at work: a small
// Dozo face, the saying in Japanese and Turkish (the same two lines in every language, not
// translated) written out once, and the signature as a status chip. Only the signature's accessible
// name follows the page's language. The writing is held back only under a class theme.js sets, so
// without the script, or with reduced motion, every word simply shows.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const dir = new URL("../landing/", import.meta.url);
const read = (path) => readFileSync(new URL(path, dir), "utf8");
const pages = readdirSync(dir, { recursive: true })
  .filter((path) => path.endsWith(".html"))
  .filter((path) => read(path).includes("<footer"))
  .sort();

const japanese = "あらゆる知者の上に、なお知る者あり。";
const turkish = "Her ilmin üstünde daha iyi bilen vardır.";
const named = { en: "Made by ssilistre.dev", tr: "ssilistre.dev tarafından yapıldı" };
const credit = {
  en: "Source available. Elastic License 2.0 and Apache-2.0",
  tr: "Kaynak kodu erişilebilir. Elastic License 2.0 ve Apache-2.0",
};

test("footer pages are found in both languages", () => {
  for (const page of ["index.html", "404.html", "privacy/index.html", "vs/openclaw/index.html"]) {
    assert.ok(pages.includes(page), page);
    assert.ok(pages.includes(`tr/${page}`), `tr/${page}`);
  }
});

for (const page of pages) {
  test(`${page}: maker line under the licence line`, () => {
    const html = read(page);
    const lang = html.match(/<html lang="([a-z]{2})"/)?.[1];
    assert.ok(lang in named, `${page}: page language ${lang} has no signature name`);
    const footer = html.slice(html.indexOf("<footer"), html.indexOf("</footer>"));
    assert.ok(
      footer.includes(`<p class="credit">${credit[lang]}</p>`),
      `${page}: licence line changed`,
    );
    const maker = footer.match(/<p class="maker">[\s\S]*?<\/p>/)?.[0];
    assert.ok(maker, `${page}: no maker line in the footer`);
    assert.ok(
      footer.indexOf(maker) > footer.indexOf('<p class="credit">'),
      `${page}: the maker line belongs under the licence line`,
    );
    assert.match(
      maker,
      /<span class="face" aria-hidden="true"><svg [^>]*>[\s\S]*?<g class="eyes">/,
      `${page}: the face is decoration with eyes to blink`,
    );
    assert.ok(
      maker.includes('<span class="mthink" aria-hidden="true">'),
      `${page}: thinking bar hidden from screen readers`,
    );
    assert.ok(
      maker.includes(
        `<span class="ln kana" lang="ja" aria-hidden="true"><span>${japanese}</span></span>`,
      ),
      `${page}: Japanese saying missing or not hidden from screen readers`,
    );
    assert.ok(
      maker.includes(`<span class="ln" lang="tr"><span>${turkish}</span></span>`),
      `${page}: Turkish saying`,
    );
    assert.ok(
      maker.includes(
        `<a class="link sig" href="https://ssilistre.dev" rel="noopener" aria-label="${named[lang]}"><span class="dot" aria-hidden="true"></span>ssilistre.dev</a>`,
      ),
      `${page}: signature chip`,
    );
  });
}

const css = read("landing.css");
const blocks = (query) =>
  [
    ...css.matchAll(
      new RegExp(
        `@media\\s+\\(prefers-reduced-motion:\\s*${query}\\)\\s*\\{((?:[^{}]|\\{[^{}]*\\})*)\\}`,
        "g",
      ),
    ),
  ].map((match) => match[1]);

test("the writing is held back only under the script's class and only with motion allowed", () => {
  const moving = blocks("no-preference").join("\n");
  let outside = css;
  for (const block of blocks("no-preference")) outside = outside.replace(block, "");
  assert.doesNotMatch(
    outside,
    /clip-path:\s*inset\(0\s+100%/,
    "text hidden outside the motion block",
  );
  const hides = [
    ...moving.matchAll(/([^{}]+)\{[^}]*clip-path:\s*inset\(0\s+100%\s+0\s+0\)[^}]*\}/g),
  ];
  assert.ok(hides.length > 0, "no rule holds the lines back before they are written");
  for (const [, selectors] of hides)
    for (const selector of selectors.split(","))
      assert.match(
        selector.trim(),
        /^\.js\s+/,
        `${selector.trim()}: hides text without the script`,
      );
  assert.match(
    moving,
    /\.js\s+footer\.on\s+\.ln\s*>\s*span\s*\{\s*animation:\s*type\s/,
    "lines are written",
  );
});

test("the maker line does not move under reduced motion", () => {
  const reduced = blocks("reduce").join("\n");
  assert.match(
    reduced,
    /\.maker\s+\*\s*,\s*\.maker\s+::after\s*\{\s*animation:\s*none\s*!important\s*;?\s*\}/,
    "reduced motion stops the line",
  );
});

// theme.js against a minimal page: it sets the class that allows holding the line back only when it
// can also watch for the footer, and lets it be written once, the first time it comes into view.
function runTheme({ observer }) {
  const classes = new Set();
  const footerClasses = new Set();
  const watched = [];
  let ready;
  let disconnected = false;
  const maker = {};
  const context = {
    URL,
    URLSearchParams,
    location: new URL("https://dozo.bot/"),
    history: { state: null, replaceState() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener: (type, listener) => {
      if (type === "DOMContentLoaded") ready = listener;
    },
    document: {
      documentElement: { dataset: {}, classList: { add: (name) => classes.add(name) } },
      querySelectorAll: () => [],
      querySelector: (selector) =>
        ({
          footer: { classList: { add: (name) => footerClasses.add(name) } },
          ".maker": maker,
        })[selector] ?? null,
      getElementById: () => ({ addEventListener() {} }),
    },
  };
  if (observer)
    context.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(target) {
        watched.push({ target, callback: this.callback });
      }
      disconnect() {
        disconnected = true;
      }
    };
  runInNewContext(read("theme.js"), context);
  ready();
  return { classes, footerClasses, watched, maker, disconnected: () => disconnected };
}

test("theme.js: the footer's line is written once, when it comes into view", () => {
  const run = runTheme({ observer: true });
  assert.ok(run.classes.has("js"));
  assert.equal(run.watched.length, 1);
  assert.equal(run.watched[0].target, run.maker);
  run.watched[0].callback([{ isIntersecting: false }]);
  assert.equal(run.footerClasses.has("on"), false);
  run.watched[0].callback([{ isIntersecting: true }]);
  assert.ok(run.footerClasses.has("on"));
  assert.ok(run.disconnected());
});

test("theme.js: without a way to watch the footer, nothing is held back", () => {
  const run = runTheme({ observer: false });
  assert.equal(run.classes.has("js"), false);
});

test("theme.js stores nothing", () => {
  assert.doesNotMatch(read("theme.js"), /localStorage|sessionStorage|document\.cookie|indexedDB/);
});
