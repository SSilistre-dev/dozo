// Every landing page with a footer carries the maker's line under the licence line: the saying in
// Japanese and Turkish (the same two lines in every language, not translated) and the signature
// link. Only the signature's accessible name follows the page's language.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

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
    assert.ok(
      maker.includes(`<span class="kana" lang="ja" aria-hidden="true">${japanese}</span>`),
      `${page}: Japanese saying missing or not hidden from screen readers`,
    );
    assert.ok(maker.includes(`<span lang="tr">${turkish}</span>`), `${page}: Turkish saying`);
    assert.ok(
      maker.includes(
        `<a class="link sig" href="https://ssilistre.dev" rel="noopener" aria-label="${named[lang]}">ssilistre.dev</a>`,
      ),
      `${page}: signature link`,
    );
  });
}

test("the signature's underline animation is off under reduced motion", () => {
  const css = read("landing.css");
  assert.match(css, /\.sig\{[^}]*animation:sig-ink /, "signature draws its underline");
  const reduced = css.match(/@media \(prefers-reduced-motion:reduce\)\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(reduced, /\.sig\b[^{]*\{[^}]*animation:none/, "reduced motion stops the signature");
});
