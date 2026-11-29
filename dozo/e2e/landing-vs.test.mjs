// The "Dozo vs X" pages (dozo/landing/vs/<slug>/ and dozo/landing/tr/vs/<slug>/) and their index
// (vs/ and tr/vs/) are written by dozo/landing/vs/build.mjs from dozo/landing/vs/data.json, and the
// output is committed. This holds the committed tree to the generator, every claim about another
// product to a source on that product's own pages that is not too old to trust, and every summing-up
// sentence (the short answer, when the other product fits better) to rows the product already has.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { data, render, rowKeys } from "../landing/vs/build.mjs";

const dir = new URL("../landing/", import.meta.url);
const read = (path) => readFileSync(new URL(path, dir), "utf8");
const site = "https://dozo.bot";
const day = 24 * 60 * 60 * 1000;
const maxAgeDays = 180;
const output = render();
const page = (lang, slug) => `${lang === "en" ? "" : `${lang}/`}vs/${slug}/index.html`;
const index = (lang) => `${lang === "en" ? "" : `${lang}/`}vs/index.html`;
const home = (lang) => `${lang === "en" ? "" : `${lang}/`}index.html`;
const unescape = (value) => value.replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

test("the committed pages, sitemap block and home links are what the generator writes", () => {
  for (const [path, html] of output)
    assert.equal(read(path), html, `${path} is out of date: run node dozo/landing/vs/build.mjs`);
  const slugs = data.products.map((product) => product.slug).sort();
  for (const root of ["vs/", "tr/vs/"]) {
    const dirs = readdirSync(new URL(root, dir), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    assert.deepEqual(dirs, slugs, `${root}: a page without data, or data without a page`);
  }
  // The index of the comparisons is the generator's too.
  for (const lang of ["en", "tr"]) assert.ok(output.has(index(lang)), index(lang));
});

// The home page names no product: under the plans, one link to the index, which lists them all.
test("each home page links the comparisons with one link to their index", () => {
  for (const lang of ["en", "tr"]) {
    const html = read(home(lang));
    const block = html.slice(html.indexOf("<!-- compare: written by vs/build.mjs -->"), html.indexOf("<!-- /compare -->"));
    assert.match(block, /^<!-- compare: written by vs\/build\.mjs -->\n {4}<p class="cmp"><a href="vs\/">[^<]+<\/a><\/p>\n$/, home(lang));
    assert.equal(html.split('href="vs/').length - 1, 1, `${home(lang)}: a link to one comparison`);
  }
});

// A summing-up sentence only says again what the product's own verified rows (and Dozo's column for
// the same rows) say: it names the rows it rests on, and each must be one the product has.
const derived = (product, field) => product[field] ?? [];
test("each short answer and each 'fits better' sentence rests on rows the product has", () => {
  for (const product of data.products) {
    const keys = new Set(product.rows.map((row) => row.key));
    const short = derived(product, "short");
    assert.ok(short.length >= 2 && short.length <= 3, `${product.slug}: ${short.length} short-answer sentences, want 2 or 3`);
    const fits = derived(product, "fits");
    assert.ok(fits.length <= 2, `${product.slug}: ${fits.length} 'fits better' sentences, at most 2`);
    for (const [field, list] of [["short", short], ["fits", fits]])
      for (const [at, sentence] of list.entries()) {
        const where = `${product.slug} ${field}[${at}]`;
        assert.ok(sentence.en?.trim() && sentence.tr?.trim(), `${where}: text in both languages`);
        assert.ok(Array.isArray(sentence.rows) && sentence.rows.length > 0, `${where}: names no row`);
        for (const key of sentence.rows)
          assert.ok(keys.has(key), `${where}: rests on "${key}", a row ${product.name} does not have`);
      }
  }
});

test("each page shows its short answer, its 'fits better' sentences only when it has some, and the Dozo scene", () => {
  for (const product of data.products)
    for (const lang of ["en", "tr"]) {
      const file = page(lang, product.slug);
      const html = read(file);
      for (const sentence of derived(product, "short"))
        assert.ok(unescape(html).includes(`<p>${sentence[lang]}</p>`), `${file}: short answer ${sentence[lang]}`);
      const fits = derived(product, "fits");
      assert.equal(/<section class="fits[ "]/.test(html), fits.length > 0, `${file}: the 'fits better' section`);
      for (const sentence of fits) assert.ok(unescape(html).includes(`<p>${sentence[lang]}</p>`), `${file}: ${sentence[lang]}`);
      // The motif is decoration: the kanji and the dragon are hidden from screen readers.
      assert.match(html, /<span class="kj" aria-hidden="true" lang="ja">比較<\/span>/, file);
      assert.match(html, /<img class="vdrg" src="(\.\.\/)+dragon-head\.svg" alt="" aria-hidden="true"/, file);
      // The scene is the home page's own ask cards, as a still frame: no buttons, no script.
      const scene = html.match(/<ul class="ui asks vscene"[^>]*>([\s\S]*?)<\/ul>\n/)?.[1];
      assert.ok(scene, `${file}: no Dozo scene`);
      assert.doesNotMatch(scene, /<button/, `${file}: a still scene has no buttons`);
      assert.equal((scene.match(/<span class="hanko"/g) ?? []).length, 1, `${file}: one seal`);
      const own = read(home(lang));
      for (const [, card] of scene.matchAll(/<div class="aqt">([\s\S]*?)<\/div>\n/g))
        assert.ok(own.includes(`<div class="aqt">${card}</div>`), `${file}: a card the home page does not have`);
      assert.doesNotMatch(html, /landing\.js/, `${file}: the home page's script is not loaded here`);
    }
});

test("each product has a slug, a name, an official address and at least four sourced rows", () => {
  const seen = new Set();
  for (const product of data.products) {
    const { slug, name, officialUrl, summary, rows, sources } = product;
    assert.match(slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, slug);
    assert.ok(!seen.has(slug), `${slug} twice`);
    seen.add(slug);
    assert.ok(name.trim(), slug);
    assert.match(officialUrl, /^https:\/\//, slug);
    assert.ok(summary.en.trim() && summary.tr.trim(), `${slug}: summary in both languages`);
    // A page with fewer verified rows says too little to be fair to either side: leave it out.
    assert.ok(rows.length >= 4, `${slug}: ${rows.length} rows; fewer than 4 is not published`);
    const keys = rows.map((row) => row.key);
    assert.deepEqual(
      keys,
      rowKeys.filter((key) => keys.includes(key)),
      `${slug}: rows are known keys, each once, in the table's order`,
    );
    for (const row of rows) {
      assert.ok(row.en.trim() && row.tr.trim(), `${slug} ${row.key}: text in both languages`);
      // A row may rest on several of the product's pages; it needs at least one.
      assert.ok(Array.isArray(row.sources) && row.sources.length > 0, `${slug} ${row.key}: no source`);
      for (const source of row.sources) {
        assert.match(source, /^https:\/\//, `${slug} ${row.key}: ${source}`);
        assert.ok(sources.includes(source), `${slug} ${row.key}: ${source} not in sources`);
      }
    }
    for (const source of sources) {
      assert.ok(
        rows.some((row) => row.sources.includes(source)),
        `${slug}: ${source} backs no row`,
      );
      // A competitor's comparison page is never a source for a third product.
      if (slug !== "turnstone") assert.doesNotMatch(source, /myturnstone\.ai/, slug);
    }
  }
  for (const key of rowKeys) {
    assert.ok(data.labels[key].en && data.labels[key].tr, key);
    assert.ok(data.dozo[key].en && data.dozo[key].tr, key);
  }
});

test("a page whose facts were checked more than 180 days ago fails", () => {
  for (const { slug, checked } of data.products) {
    assert.match(checked, /^\d{4}-\d{2}-\d{2}$/, slug);
    const age = (Date.now() - Date.parse(`${checked}T00:00:00Z`)) / day;
    assert.ok(age > -1, `${slug}: checked on ${checked}, a date in the future`);
    assert.ok(
      age <= maxAgeDays,
      `${slug}: checked on ${checked}, more than ${maxAgeDays} days ago. Re-verify every row against its official pages and update "checked", or remove the page`,
    );
  }
});

test("each page links every row's source, says when it was checked and where to report a mistake", () => {
  assert.ok(
    read("privacy/index.html").includes(`mailto:${data.contact}`),
    `${data.contact} is not the contact address the legal pages publish`,
  );
  for (const product of data.products) {
    for (const lang of ["en", "tr"]) {
      const file = page(lang, product.slug);
      const html = read(file);
      assert.match(html, new RegExp(`<h1>Dozo vs ${product.name}</h1>`), file);
      const list = html.slice(html.indexOf("</table>"));
      // One Download button and nothing else this large.
      assert.equal((html.match(/<a class="pill lg/g) ?? []).length, 1, `${file}: one Download button`);
      for (const source of product.sources)
        assert.ok(
          list.includes(`<a href="${source}" rel="noopener nofollow">`),
          `${file}: ${source}`,
        );
      assert.equal(
        (html.match(/<tr><th scope="row">/g) ?? []).length,
        product.rows.length,
        `${file}: one table row per sourced row`,
      );
      assert.ok(html.includes(`mailto:${data.contact}`), file);
    }
  }
});

test("the English and Turkish page of a product have the same structure", () => {
  // Which language link is the current one differs by design; the switcher is checked above.
  const shape = (html) =>
    [...html.matchAll(/<(\/?[a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>/g)].map(
      ([, name, attrs]) =>
        [name, ...[...attrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)]
          .filter(([, key]) => key !== "aria-current")
          .map(([, key, value = ""]) =>
            ["class", "rel", "scope", "colspan", "id", "type"].includes(key) ? `${key}=${value}` : key,
          )].join(" "),
    );
  for (const [en, tr] of [...data.products.map(({ slug }) => [page("en", slug), page("tr", slug)]), [index("en"), index("tr")]]) {
    const a = shape(read(en));
    const b = shape(read(tr));
    const at = a.findIndex((line, i) => line !== b[i]);
    assert.equal(at === -1 && b.length !== a.length ? a.length : at, -1, `${en}: ${a[at]} / ${b[at]}`);
  }
});

test("the index lists every comparison with its one-sentence summary, in data order", () => {
  for (const lang of ["en", "tr"]) {
    const html = read(index(lang));
    const items = [...html.matchAll(/<li><a href="([^"]+)">([^<]+)<\/a><p>([^<]+)<\/p><\/li>/g)];
    assert.deepEqual(
      items.map(([, href, name, summary]) => [href, unescape(name), unescape(summary)]),
      data.products.map((product) => [`${product.slug}/`, product.name, product.summary[lang]]),
      index(lang),
    );
    assert.match(html, /<span class="kj" aria-hidden="true" lang="ja">比較<\/span>/, index(lang));
  }
  // Each comparison page links the index and every other comparison.
  for (const product of data.products)
    for (const lang of ["en", "tr"]) {
      const html = read(page(lang, product.slug));
      assert.ok(html.includes('<a href="../">'), `${page(lang, product.slug)}: no link to the index`);
      for (const other of data.products)
        if (other !== product) assert.ok(html.includes(`<a href="../${other.slug}/">`), `${page(lang, product.slug)}: ${other.slug}`);
    }
});

test("each page is indexable, with its canonical, its alternates and its own words", () => {
  for (const slug of [...data.products.map((product) => product.slug), ""]) {
    const path = slug ? `${slug}/` : "";
    const at = { en: `${site}/vs/${path}`, tr: `${site}/tr/vs/${path}` };
    const seen = new Set();
    for (const lang of ["en", "tr"]) {
      const file = slug ? page(lang, slug) : index(lang);
      const html = read(file);
      assert.match(html, new RegExp(`<html lang="${lang}">`), file);
      assert.doesNotMatch(html, /name="robots"/, `${file} must be indexable`);
      assert.doesNotMatch(html, /application\/ld\+json/, `${file}: no JSON-LD`);
      assert.match(html, new RegExp(`<link rel="canonical" href="${at[lang]}">`), file);
      assert.match(html, new RegExp(`<meta property="og:url" content="${at[lang]}">`), file);
      for (const [code, href] of [...Object.entries(at), ["x-default", at.en]])
        assert.match(html, new RegExp(`<link rel="alternate" hreflang="${code}" href="${href}">`), file);
      // The switcher opens the same comparison in the other language; the English link says the choice.
      const switcher = [...html.matchAll(/<a class="link" href="([^"]*)" lang="(\w+)" hreflang="\w+" aria-label="[^"]+"( aria-current="page")?>/g)];
      assert.deepEqual(
        switcher.map(([, href, code, current]) => [code, new URL(href, at[lang]).href, Boolean(current)]),
        [
          ["en", at.en + (lang === "en" ? "" : "?lang=en"), lang === "en"],
          ["tr", at.tr, lang === "tr"],
        ],
        file,
      );
      const title = html.match(/<title>([^<]*)<\/title>/)[1];
      const desc = html.match(/<meta name="description" content="([^"]*)"/)[1];
      assert.ok(title.length <= 65, `${file}: title is ${title.length} characters`);
      assert.ok(desc.length >= 80 && desc.length <= 175, `${file}: description is ${desc.length}`);
      assert.ok(!seen.has(title) && !seen.has(desc), `${file} repeats the other language`);
      seen.add(title).add(desc);
      for (const key of ["og:title", "og:description", "og:image", "og:locale"])
        assert.match(html, new RegExp(`<meta property="${key}" content="[^"]+">`), `${file}: ${key}`);
    }
  }
});

test("no comparison page calls Dozo open source", () => {
  const claim = /open[\s-]?source|açık[\s-]?kayna|kayna(k|ğı)(\s+kodu)?\s+açık/i;
  for (const lang of ["en", "tr"]) {
    for (const { slug } of data.products) assert.doesNotMatch(read(page(lang, slug)), claim, page(lang, slug));
    assert.doesNotMatch(read(index(lang)), claim, index(lang));
    assert.doesNotMatch(data.dozo.source[lang], claim);
  }
});
